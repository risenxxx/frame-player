/** Which desktop we are on. The host layer decides it, from Skathi's `skathi:os`
 *  (`$host/platform`); this is the page's name for it, a constant by the time
 *  anything is imported, so it can be read during init. */
export { IS_MAC, IS_WINDOWS } from '$host/platform';
