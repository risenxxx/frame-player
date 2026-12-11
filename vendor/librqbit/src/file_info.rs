use std::path::PathBuf;

use librqbit_core::torrent_metainfo::FileDetailsAttrs;

#[derive(Debug, Clone)]
pub struct FileInfo {
    pub relative_filename: PathBuf,
    pub offset_in_torrent: u64,
    pub piece_range: std::ops::Range<u32>,
    pub attrs: FileDetailsAttrs,
    pub len: u64,
}

// Iterate file pieces in the following order: first, last, everything else from start to end.
fn iter_piece_priorities(range: std::ops::Range<usize>) -> impl Iterator<Item = usize> {
    // First and last of each file first, then the rest of pieces in that file.
    let r = range;
    use std::iter::once;

    let first = once(r.start);
    let last = once(r.start + r.len().overflowing_sub(1).0); // it's ok if it repeats, doesn't matter
    let mid = r.clone().skip(1).take(r.len().overflowing_sub(2).0);

    // The take(r.len()) is to not yield start/end pieces in case of 0 and 1 lengths.
    first.chain(last).chain(mid).take(r.len())
}

// FramePlayer patch: the same order with the rest of the pieces taken from `from` (a stream's
// position) to the end, then from the start up to it: first, last, `from..`, `..from`. A viewer who
// seeks to the middle needs what follows the seek point next, not what precedes it. First and last
// stay first: they are two pieces, the container's header and (MP4 moov, MKV cues) its index, which
// mpv reads to open the file and any later reopen (a resume, a preview decoder) reads again. With
// `from` at or before the second piece this is `iter_piece_priorities` exactly.
fn iter_piece_priorities_from(
    range: std::ops::Range<usize>,
    from: usize,
) -> impl Iterator<Item = usize> {
    let r = range;
    use std::iter::once;

    let first = once(r.start);
    let last = once(r.start + r.len().saturating_sub(1)); // repeats `first` below two pieces
    let mid_start = r.start + 1;
    let mid_end = r.end.saturating_sub(1).max(mid_start);
    let split = from.clamp(mid_start, mid_end);

    first
        .chain(last)
        .chain(split..mid_end)
        .chain(mid_start..split)
        .take(r.len())
}

impl FileInfo {
    pub fn piece_range_usize(&self) -> std::ops::Range<usize> {
        self.piece_range.start as usize..self.piece_range.end as usize
    }

    pub fn iter_piece_priorities(&self) -> impl Iterator<Item = usize> {
        iter_piece_priorities(self.piece_range_usize())
    }

    /// FramePlayer patch: `iter_piece_priorities` with the middle of the file taken from the piece
    /// `from` onward first (`iter_piece_priorities_from`); `None` is the upstream order.
    pub fn iter_piece_priorities_from(
        &self,
        from: Option<usize>,
    ) -> impl Iterator<Item = usize> + use<> {
        let range = self.piece_range_usize();
        let from = from.unwrap_or(range.start);
        iter_piece_priorities_from(range, from)
    }
}

#[cfg(test)]
mod tests {
    use super::{iter_piece_priorities, iter_piece_priorities_from};

    #[test]
    fn test_iter_piece_priorities() {
        let it = |r: std::ops::Range<usize>| -> Vec<usize> { iter_piece_priorities(r).collect() };
        assert_eq!(it(0..0), Vec::<usize>::new());

        assert_eq!(it(0..1), vec![0]);
        assert_eq!(it(0..2), vec![0, 1]);
        assert_eq!(it(0..3), vec![0, 2, 1]);
        assert_eq!(it(0..4), vec![0, 3, 1, 2]);
    }

    // FramePlayer patch: the order from a stream's position.
    #[test]
    fn test_iter_piece_priorities_from() {
        let it = |r: std::ops::Range<usize>, from: usize| -> Vec<usize> {
            iter_piece_priorities_from(r, from).collect()
        };
        // From the start (or anywhere before the second piece) it is the upstream order, so
        // playing from the beginning changes nothing.
        // (Upstream's own order overflows on an empty range that does not start at 0; such a file
        // is never queued, since its bytes are all there.)
        for len in 0..12 {
            for start in [0, 7] {
                if len == 0 && start > 0 {
                    continue;
                }
                let r = start..start + len;
                let upstream: Vec<usize> = iter_piece_priorities(r.clone()).collect();
                assert_eq!(it(r.clone(), start), upstream, "{r:?}");
                assert_eq!(it(r.clone(), start + 1), upstream, "{r:?}");
                assert_eq!(it(r.clone(), 0), upstream, "{r:?}");
            }
        }
        // First, last, then from the position to the end, then the part before it.
        assert_eq!(it(0..10, 5), vec![0, 9, 5, 6, 7, 8, 1, 2, 3, 4]);
        assert_eq!(it(10..20, 15), vec![10, 19, 15, 16, 17, 18, 11, 12, 13, 14]);
        // At or past the last piece: the whole middle wraps, nothing is lost or repeated.
        assert_eq!(it(0..6, 5), vec![0, 5, 1, 2, 3, 4]);
        assert_eq!(it(0..6, 100), vec![0, 5, 1, 2, 3, 4]);
        // Every piece exactly once for every position.
        for len in 0..12 {
            for from in 0..len + 2 {
                let mut v = it(3..3 + len, 3 + from);
                v.sort();
                assert_eq!(v, (3..3 + len).collect::<Vec<_>>(), "len {len} from {from}");
            }
        }
    }
}
