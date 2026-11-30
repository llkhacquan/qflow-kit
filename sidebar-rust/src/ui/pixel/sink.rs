use std::collections::BTreeSet;
use std::io;
use std::path::PathBuf;
use std::time::Duration;

use tiny_skia::Pixmap;

use super::layer::Anim;

pub trait ImageSink {
    fn put(&mut self, id: u32, cells: (u16, u16), png: &[u8]) -> io::Result<()>;
    fn evict(&mut self, id: u32) -> io::Result<()>;
}

#[derive(Clone, Debug, PartialEq)]
pub struct Uploaded {
    pub ids: Vec<u32>,
    pub anim: Option<Anim>,
}

impl Uploaded {
    pub fn id_at(&self, elapsed: Duration) -> u32 {
        let k = self.anim.map_or(0, |a| a.frame_at(elapsed)) as usize;
        self.ids[k % self.ids.len()]
    }
}

pub fn encode(pm: &Pixmap) -> io::Result<Vec<u8>> {
    pm.encode_png().map_err(|e| io::Error::other(e.to_string()))
}

#[derive(Default)]
pub struct MemorySink {
    pub live: BTreeSet<u32>,
    pub puts: usize,
    pub evicted: Vec<u32>,
    pub order: Vec<u32>,
}

impl ImageSink for MemorySink {
    fn put(&mut self, id: u32, _cells: (u16, u16), _png: &[u8]) -> io::Result<()> {
        self.puts += 1;
        self.order.push(id);
        self.live.insert(id);
        Ok(())
    }

    fn evict(&mut self, id: u32) -> io::Result<()> {
        self.live.remove(&id);
        self.evicted.push(id);
        Ok(())
    }
}

pub struct FileSink {
    pub dir: PathBuf,
    pub prefix: String,
}

impl FileSink {
    fn path(&self, id: u32) -> PathBuf {
        self.dir.join(format!("{}-{id:03}.png", self.prefix))
    }
}

impl ImageSink for FileSink {
    fn put(&mut self, id: u32, _cells: (u16, u16), png: &[u8]) -> io::Result<()> {
        std::fs::write(self.path(id), png)
    }

    fn evict(&mut self, id: u32) -> io::Result<()> {
        match std::fs::remove_file(self.path(id)) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        }
    }
}

/// Buffers escape sequences; the caller writes `out` to the tty while the
/// pane is visible (tmux drops uploads to a hidden pane).
pub struct KittySink {
    pub out: Vec<u8>,
    pub in_tmux: bool,
}

impl ImageSink for KittySink {
    fn put(&mut self, id: u32, cells: (u16, u16), png: &[u8]) -> io::Result<()> {
        crate::ui::logo::transmit(&mut self.out, id, png, cells, self.in_tmux);
        Ok(())
    }

    fn evict(&mut self, id: u32) -> io::Result<()> {
        crate::ui::logo::delete(&mut self.out, id, self.in_tmux);
        Ok(())
    }
}
