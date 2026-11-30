use std::time::Duration;

use super::layer::Anim;

/// Fastest visible animation sets the tick, capped at `max_fps`; `idle` when nothing
/// animates or everything is slower (spinners and watchers still need it).
pub fn tick_interval(
    idle: Duration,
    max_fps: f32,
    anims: impl IntoIterator<Item = Anim>,
) -> Duration {
    let fps = anims
        .into_iter()
        .filter(|a| a.frames > 1)
        .map(|a| a.fps)
        .filter(|f| f.is_finite() && *f > 0.0)
        .map(|f| f.min(max_fps))
        .fold(0.0_f32, f32::max);
    if fps <= 0.0 {
        return idle;
    }
    idle.min(Duration::from_secs_f64(1.0 / f64::from(fps)))
}

#[cfg(test)]
mod tests {
    use super::*;

    const IDLE: Duration = Duration::from_millis(150);

    fn a(frames: u32, fps: f32) -> Anim {
        Anim { frames, fps }
    }

    #[test]
    fn idle_without_animation() {
        assert_eq!(tick_interval(IDLE, 30.0, []), IDLE);
        assert_eq!(tick_interval(IDLE, 30.0, [a(1, 60.0)]), IDLE);
    }

    #[test]
    fn fastest_visible_fps_wins() {
        let t = tick_interval(IDLE, 60.0, [a(24, 4.0), a(48, 20.0), a(12, 10.0)]);
        assert_eq!(t, Duration::from_millis(50));
    }

    #[test]
    fn slow_animation_keeps_idle_tick() {
        assert_eq!(tick_interval(IDLE, 60.0, [a(24, 2.0)]), IDLE);
    }

    #[test]
    fn cap_limits_fps() {
        assert_eq!(
            tick_interval(IDLE, 20.0, [a(48, 120.0)]),
            Duration::from_millis(50)
        );
    }

    #[test]
    fn bad_fps_ignored() {
        assert_eq!(
            tick_interval(IDLE, 60.0, [a(48, 0.0), a(48, f32::NAN)]),
            IDLE
        );
    }
}
