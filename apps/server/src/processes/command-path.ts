export let desktopCommandPathReady: Promise<void> | undefined;

export function prepareDesktopCommandPath(path: Promise<string | undefined>) {
  desktopCommandPathReady = path.then((value) => {
    if (value) process.env.PATH = value;
  });
}
