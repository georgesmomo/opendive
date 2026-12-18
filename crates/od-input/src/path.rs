//! Smooth cursor paths: a gentle arc (quadratic Bézier) traversed with a minimum-jerk profile.

use crate::{CursorSpeed, Point};
use std::time::Duration;

/// Interval between two injected motion events.
pub const STEP: Duration = Duration::from_millis(8);

/// Base travel time for a ~1000 px move.
pub fn base_ms(speed: CursorSpeed) -> f64 {
    match speed {
        CursorSpeed::Deliberate => 600.0,
        CursorSpeed::Balanced => 250.0,
        CursorSpeed::Fast => 90.0,
        CursorSpeed::Instant => 0.0,
    }
}

/// Travel time scaled by distance: short hops are quicker, long ones a bit slower
/// (√ scaling, clamped to 0.35×..1.5× of the base).
pub fn duration(speed: CursorSpeed, from: Point, to: Point) -> Duration {
    let d = dist(from, to);
    if speed == CursorSpeed::Instant || d < 1.0 {
        return Duration::ZERO;
    }
    let k = (d / 1000.0).sqrt().clamp(0.35, 1.5);
    Duration::from_secs_f64(base_ms(speed) * k / 1000.0)
}

pub fn dist(a: Point, b: Point) -> f64 {
    (((b.x - a.x) as f64).powi(2) + ((b.y - a.y) as f64).powi(2)).sqrt()
}

/// Minimum-jerk easing: 0→1 with zero velocity and acceleration at both ends.
pub fn ease(t: f64) -> f64 {
    let t = t.clamp(0.0, 1.0);
    t * t * t * (10.0 - 15.0 * t + 6.0 * t * t)
}

/// Intermediate points (excluding `from`, always ending exactly at `to`), one per [`STEP`].
/// Empty for a zero-length move; `[to]` for `Instant`.
pub fn path(from: Point, to: Point, speed: CursorSpeed) -> Vec<Point> {
    if from == to {
        return vec![];
    }
    let dur = duration(speed, from, to);
    let n = (dur.as_secs_f64() / STEP.as_secs_f64()).round() as usize;
    if n < 2 {
        return vec![to];
    }
    let (fx, fy) = (from.x as f64, from.y as f64);
    let (tx, ty) = (to.x as f64, to.y as f64);
    let (dx, dy) = (tx - fx, ty - fy);
    let d = (dx * dx + dy * dy).sqrt();
    // Control point: midpoint pushed sideways by 6 % of the distance (max 60 px), always to the
    // same side relative to the direction so the arc looks natural and deterministic.
    let bow = (d * 0.06).min(60.0);
    let (nx, ny) = (-dy / d, dx / d);
    let (cx, cy) = (fx + dx / 2.0 + nx * bow, fy + dy / 2.0 + ny * bow);
    let mut out: Vec<Point> = Vec::with_capacity(n);
    for i in 1..=n {
        let t = ease(i as f64 / n as f64);
        let u = 1.0 - t;
        let x = u * u * fx + 2.0 * u * t * cx + t * t * tx;
        let y = u * u * fy + 2.0 * u * t * cy + t * t * ty;
        let p = Point::new(x.round() as i32, y.round() as i32);
        if out.last() != Some(&p) && p != from {
            out.push(p);
        }
    }
    if out.last() != Some(&to) {
        out.push(to);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn durations_follow_speed_and_distance() {
        let a = Point::new(0, 0);
        let far = Point::new(1000, 0);
        let ms = |s, b| duration(s, a, b).as_millis() as i64;
        assert_eq!(ms(CursorSpeed::Deliberate, far), 600);
        assert_eq!(ms(CursorSpeed::Balanced, far), 250);
        assert_eq!(ms(CursorSpeed::Fast, far), 90);
        assert_eq!(ms(CursorSpeed::Instant, far), 0);
        // short hops are faster but not instantaneous, long ones capped at 1.5×
        assert_eq!(ms(CursorSpeed::Balanced, Point::new(10, 0)), 87);
        assert_eq!(ms(CursorSpeed::Balanced, Point::new(5000, 0)), 375);
        assert_eq!(ms(CursorSpeed::Balanced, a), 0);
    }

    #[test]
    fn ease_is_monotonic_and_bounded() {
        let mut prev = 0.0;
        for i in 0..=100 {
            let v = ease(i as f64 / 100.0);
            assert!(v >= prev && (0.0..=1.0).contains(&v));
            prev = v;
        }
        assert_eq!(ease(0.0), 0.0);
        assert_eq!(ease(1.0), 1.0);
        // slow start: first 10 % of time covers < 1 % of the way
        assert!(ease(0.1) < 0.01);
    }

    #[test]
    fn path_shape() {
        let a = Point::new(100, 100);
        let b = Point::new(900, 500);
        let p = path(a, b, CursorSpeed::Balanced);
        assert_eq!(*p.last().unwrap(), b);
        let expect = (duration(CursorSpeed::Balanced, a, b).as_secs_f64() / STEP.as_secs_f64())
            .round() as usize;
        assert!(
            p.len() > expect / 2 && p.len() <= expect,
            "{} vs {expect}",
            p.len()
        );
        // no duplicates, no jumps larger than a reasonable step, stays near the segment
        for w in p.windows(2) {
            assert_ne!(w[0], w[1]);
            assert!(dist(w[0], w[1]) < 120.0);
        }
        let d = dist(a, b);
        for q in &p {
            // distance from the straight line ≤ bow
            let (dx, dy) = ((b.x - a.x) as f64, (b.y - a.y) as f64);
            let off = ((q.x - a.x) as f64 * dy - (q.y - a.y) as f64 * dx).abs() / d;
            assert!(off <= 0.06 * d / 2.0 + 2.0, "{off}");
        }
        // the arc actually bends
        let mid = p[p.len() / 2];
        let (dx, dy) = ((b.x - a.x) as f64, (b.y - a.y) as f64);
        assert!(((mid.x - a.x) as f64 * dy - (mid.y - a.y) as f64 * dx).abs() / d > 5.0);
    }

    #[test]
    fn instant_and_degenerate() {
        let a = Point::new(5, 5);
        assert_eq!(
            path(a, Point::new(800, 5), CursorSpeed::Instant),
            vec![Point::new(800, 5)]
        );
        assert!(path(a, a, CursorSpeed::Deliberate).is_empty());
        assert_eq!(
            *path(a, Point::new(6, 5), CursorSpeed::Deliberate)
                .last()
                .unwrap(),
            Point::new(6, 5)
        );
        let slow = path(a, Point::new(1005, 5), CursorSpeed::Deliberate).len();
        let fast = path(a, Point::new(1005, 5), CursorSpeed::Fast).len();
        assert!(slow > 3 * fast, "{slow} {fast}");
    }
}
