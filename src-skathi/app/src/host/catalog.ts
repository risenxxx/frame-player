// Feature `catalog`: the metadata proxy and the indexer. None of it is ported.
import { notYet } from './unavailable';

export function catalogConfig<R>(_arg: { url: string }): Promise<R> {
  return notYet('catalog', 'catalog.config');
}
export function catalogReady<R = boolean>(_arg: { proxy: string }): Promise<R> {
  return notYet('catalog', 'catalog.ready');
}
export function catalogTrending<R>(_arg: { proxy: string; locale: string }): Promise<R> {
  return notYet('catalog', 'catalog.trending', []);
}
export function catalogSearch<R>(_arg: { proxy: string; query: string; locale: string }): Promise<R> {
  return notYet('catalog', 'catalog.search', []);
}
export function catalogDetails<R>(_arg: { proxy: string; kind: string; id: number; locale: string }): Promise<R> {
  return notYet('catalog', 'catalog.details');
}
export function catalogReleases<R>(_arg: { base: string; key: string; title: string; originalTitle: string | null; year: number | null; season: number | null }): Promise<R> {
  return notYet('catalog', 'catalog.releases', []);
}
export function catalogFindUpdate<R>(_arg: {
  base: string;
  key: string;
  title: string;
  originalTitle: string | null;
  year: number | null;
  season: number | null;
  knownUrl: string | null;
  knownHash: string;
  knownName: string | null;
  knownQuality: number | null;
}): Promise<R> {
  return notYet('catalog', 'catalog.findUpdate');
}
export function catalogTorrent<R>(_arg: { url: string }): Promise<R> {
  return notYet('catalog', 'catalog.torrent');
}
