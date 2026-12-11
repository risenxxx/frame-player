/// Whether a remembered "title" is only mpv's stand-in for a link: the file
/// name, which mpv answers as `media-title` when the link has no title of its
/// own, and which earlier builds remembered as if it were one.
///
/// It may be the name of the same link with another tracking query (`sourceId`
/// counts them as one), so the query is not compared. What follows the name
/// must still look like a query — `?` with at least one `key=value` and no
/// spaces, or a `#` fragment — because a real title may begin with the file's
/// name: "watch? A documentary" and "watch?Why" are titles,
/// "watch?v=abc123&si=x" is not.
export function isStandInTitle(title: string, name: string | null | undefined): boolean {
  if (!name) return false;
  const base = name.split(/[?#]/)[0];
  if (!title.startsWith(base)) return false;
  const tail = title.slice(base.length);
  return tail === '' || /^(\?[^\s#=]*=[^\s#]*)?(#\S*)?$/.test(tail);
}
