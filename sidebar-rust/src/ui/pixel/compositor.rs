use std::collections::{HashMap, HashSet, VecDeque};
use std::io;
use std::sync::Arc;
use std::sync::mpsc::{self, Receiver, Sender};
use std::thread;

use super::placeholder::image_id;
use super::scene::CardScene;
use super::sink::{ImageSink, Uploaded, encode};

/// Byte cost of a frame set as the terminal holds it (decoded RGBA).
pub const DEFAULT_BUDGET: usize = 96 << 20;

struct Job {
    key: u64,
    scene: Arc<CardScene>,
    still: bool,
}

impl Job {
    fn quick(&self) -> bool {
        self.still || self.scene.frames() == 1
    }
}

struct Done {
    key: u64,
    cells: (u16, u16),
    /// None: the scene cannot render (fonts missing); stays cached so it is not retried.
    pngs: Option<Vec<Vec<u8>>>,
    decoded: usize,
    uploaded: Option<Uploaded>,
    still: bool,
}

struct Entry {
    cells: (u16, u16),
    pngs: Option<Arc<Vec<Vec<u8>>>>,
    decoded: usize,
    uploaded: Option<Uploaded>,
    sunk: usize,
    used: u64,
    still: bool,
}

pub struct Compositor {
    jobs: Option<Sender<Job>>,
    done: Receiver<Done>,
    worker: Option<thread::JoinHandle<()>>,
    cache: HashMap<u64, Entry>,
    pending: HashSet<u64>,
    queued: Vec<Job>,
    budget: usize,
    frame: u64,
}

impl Compositor {
    /// `notify` runs on the worker after each finished scene: wake the UI loop.
    pub fn new(budget: usize, notify: impl Fn() + Send + 'static) -> Self {
        let (jobs, job_rx) = mpsc::channel::<Job>();
        let (done_tx, done) = mpsc::channel();
        let worker = thread::Builder::new()
            .name("pixel-raster".into())
            .spawn(move || {
                let mut quick = VecDeque::new();
                let mut fulls = VecDeque::new();
                loop {
                    while let Ok(j) = job_rx.try_recv() {
                        if j.quick() { &mut quick } else { &mut fulls }.push_back(j);
                    }
                    let job = match quick.pop_front().or_else(|| fulls.pop_front()) {
                        Some(j) => j,
                        None => match job_rx.recv() {
                            Ok(j) => j,
                            Err(_) => return,
                        },
                    };
                    if done_tx.send(raster(job)).is_err() {
                        return;
                    }
                    notify();
                }
            })
            .expect("spawn pixel raster worker");
        Compositor {
            jobs: Some(jobs),
            done,
            worker: Some(worker),
            cache: HashMap::new(),
            pending: HashSet::new(),
            queued: Vec::new(),
            budget,
            frame: 0,
        }
    }

    /// Entries looked up after this call count as on screen and are never evicted this frame.
    pub fn begin_frame(&mut self) {
        self.frame += 1;
    }

    /// Ready ids for the scene, or None while it renders (show text cards meanwhile).
    /// An animated scene first comes back as its frame 0 alone, then as the full set.
    pub fn get(&mut self, scene: CardScene, sink: &mut dyn ImageSink) -> Option<Uploaded> {
        let key = scene.key();
        if self.cache.contains_key(&key) {
            return self.cached(key, sink);
        }
        if self.pending.insert(key) {
            let scene = Arc::new(scene);
            if scene.frames() > 1 {
                self.queued.push(Job {
                    key,
                    scene: scene.clone(),
                    still: true,
                });
            }
            self.queued.push(Job {
                key,
                scene,
                still: false,
            });
        }
        None
    }

    // stills and static scenes (~3 ms) go before any animated set (~200 ms each)
    fn send_queued(&mut self) {
        let mut jobs = std::mem::take(&mut self.queued);
        jobs.sort_by_key(|j| !j.quick());
        if let Some(tx) = &self.jobs {
            for j in jobs {
                let _ = tx.send(j);
            }
        }
    }

    /// Ready ids for an already rendered key, marked on screen; never queues work.
    /// After an invalidate only frame 0 is put; `end_frame` puts the rest.
    pub fn cached(&mut self, key: u64, sink: &mut dyn ImageSink) -> Option<Uploaded> {
        let e = self.cache.get_mut(&key)?;
        e.used = self.frame;
        let (Some(pngs), Some(up)) = (&e.pngs, &e.uploaded) else {
            return e.uploaded.clone();
        };
        if e.sunk == 0 {
            put_all(sink, &up.ids[..1], e.cells, &pngs[..1]).ok()?;
            e.sunk = 1;
        }
        if e.sunk < up.ids.len() {
            return Some(Uploaded {
                ids: up.ids[..1].to_vec(),
                anim: None,
            });
        }
        Some(up.clone())
    }

    // one card's rest per draw: a full re-put on switch is ~10 MB and blocked the draw ~250 ms
    fn refill_one(&mut self, sink: &mut dyn ImageSink) -> io::Result<()> {
        let frame = self.frame;
        let Some(e) = self.cache.values_mut().find(|e| {
            e.used == frame
                && e.sunk > 0
                && e.uploaded.as_ref().is_some_and(|u| e.sunk < u.ids.len())
        }) else {
            return Ok(());
        };
        if let (Some(pngs), Some(up)) = (&e.pngs, &e.uploaded) {
            put_all(sink, &up.ids[e.sunk..], e.cells, &pngs[e.sunk..])?;
            e.sunk = up.ids.len();
        }
        Ok(())
    }

    /// Uploads finished scenes; true when one became ready (redraw to show it).
    pub fn pump(&mut self, sink: &mut dyn ImageSink) -> io::Result<bool> {
        let mut fresh = false;
        while let Ok(d) = self.done.try_recv() {
            self.absorb(d, sink)?;
            fresh = true;
        }
        Ok(fresh)
    }

    fn absorb(&mut self, d: Done, sink: &mut dyn ImageSink) -> io::Result<()> {
        let prior = self.cache.get(&d.key);
        if d.still && prior.is_some() {
            return Ok(());
        }
        if !d.still {
            self.pending.remove(&d.key);
        }
        let skip = prior.map_or(0, |e| e.sunk);
        let mut sunk = 0;
        if let (Some(pngs), Some(up)) = (&d.pngs, &d.uploaded) {
            put_all(sink, &up.ids[skip..], d.cells, &pngs[skip..])?;
            sunk = up.ids.len();
        }
        self.cache.insert(
            d.key,
            Entry {
                cells: d.cells,
                pngs: d.pngs.map(Arc::new),
                decoded: d.decoded,
                uploaded: d.uploaded,
                sunk,
                used: self.frame,
                still: d.still,
            },
        );
        Ok(())
    }

    /// The terminal may have dropped our images (pane hidden, reattach): re-put on next use.
    pub fn invalidate(&mut self) {
        for e in self.cache.values_mut() {
            e.sunk = 0;
        }
    }

    #[cfg(test)]
    pub fn pending(&self) -> usize {
        self.pending.len()
    }

    pub fn decoded_bytes(&self) -> usize {
        self.cache.values().map(|e| e.decoded).sum()
    }

    /// Evicts least recently used scenes over budget, never one looked up this frame.
    pub fn end_frame(&mut self, sink: &mut dyn ImageSink) -> io::Result<()> {
        self.send_queued();
        self.refill_one(sink)?;
        let mut total = self.decoded_bytes();
        if total <= self.budget {
            return Ok(());
        }
        let mut old: Vec<(u64, u64)> = self
            .cache
            .iter()
            .filter(|(_, e)| e.used < self.frame)
            .map(|(k, e)| (e.used, *k))
            .collect();
        old.sort_unstable();
        for (_, key) in old {
            if total <= self.budget {
                break;
            }
            let e = self.cache.remove(&key).expect("key from cache");
            total -= e.decoded;
            for id in e.uploaded.iter().flat_map(|u| &u.ids) {
                sink.evict(*id)?;
            }
        }
        Ok(())
    }

    #[cfg(test)]
    pub fn wait(&mut self, sink: &mut dyn ImageSink) -> io::Result<()> {
        self.send_queued();
        while !self.pending.is_empty() {
            let d = self.done.recv().map_err(io::Error::other)?;
            self.absorb(d, sink)?;
        }
        self.end_frame(sink)
    }
}

impl Drop for Compositor {
    fn drop(&mut self) {
        self.jobs = None;
        if let Some(w) = self.worker.take() {
            let _ = w.join();
        }
    }
}

fn put_all(
    sink: &mut dyn ImageSink,
    ids: &[u32],
    cells: (u16, u16),
    pngs: &[Vec<u8>],
) -> io::Result<()> {
    for (id, png) in ids.iter().zip(pngs) {
        sink.put(*id, cells, png)?;
    }
    Ok(())
}

fn raster(Job { key, scene, still }: Job) -> Done {
    let cells = (scene.geom.cols, scene.geom.rows);
    let count = if still { 1 } else { scene.frames() };
    // one pixmap alive at a time: holding all 48 frames left ~24 MB of freed malloc per set
    let pngs: Option<Vec<Vec<u8>>> = (0..count)
        .map(|k| scene.render(k).and_then(|pm| encode(&pm).ok()))
        .collect();
    let (w, h) = scene.geom.px();
    let decoded = pngs.as_ref().map_or(0, |p| p.len() * (w * h * 4) as usize);
    let uploaded = pngs.as_ref().map(|p| Uploaded {
        ids: (0..p.len() as u32).map(|k| image_id(key, k)).collect(),
        anim: if still { None } else { scene.anim },
    });
    Done {
        key,
        cells,
        pngs,
        decoded,
        uploaded,
        still,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ui::pixel::border;
    use crate::ui::pixel::demo;
    use crate::ui::pixel::geom::Geom;

    #[test]
    fn raster_pngs_match_render_all() {
        let geom = Geom {
            cols: 38,
            rows: 3,
            cell: (16, 34),
        };
        let scene = demo::scene(
            geom,
            "quack",
            "~/q",
            demo::FILL_ACTIVE,
            border::by_name("comet").unwrap(),
        );
        let want: Vec<Vec<u8>> = scene
            .render_all()
            .unwrap()
            .iter()
            .map(|pm| encode(pm).unwrap())
            .collect();
        assert!(want.len() > 1);
        let done = raster(Job {
            key: 1,
            scene: Arc::new(scene),
            still: false,
        });
        assert_eq!(done.pngs.unwrap(), want);
    }
}
