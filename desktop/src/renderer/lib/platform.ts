// The operating system this copy runs on, as the preload reports it (process.platform). Screens use it only to say
// the right words — "Windows" where the thing is Windows', the machine's own name for it elsewhere (AC-LNX-03).
export const PLATFORM: string = typeof window !== "undefined" && window.muse ? window.muse.platform : "win32";
export const IS_WIN = PLATFORM === "win32";
export const IS_LINUX = PLATFORM === "linux";
export const IS_MAC = PLATFORM === "darwin";
