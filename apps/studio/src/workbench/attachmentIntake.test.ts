import { describe, expect, it } from 'vitest';
import { namePastedImages, sortFiles } from './attachmentIntake.ts';

const file = (name: string, type: string, size = 4) => {
  const made = new File(['x'], name, { type });
  Object.defineProperty(made, 'size', { value: size });
  return made;
};
const names = (files: File[]) => files.map((item) => item.name);

describe('files handed to the request box in one go', () => {
  it('takes what fits and says, for each file it leaves, which one and why', () => {
    const sorted = sortFiles(
      [
        file('shot.png', 'image/png'),
        file('mock.psd', 'image/vnd.adobe.photoshop'),
        file('notes.md', 'text/markdown'),
        file('report.pdf', 'application/pdf'),
        file('archive.zip', 'application/zip'),
      ],
      { images: 3, texts: 5 },
    );
    expect(names(sorted.images)).toEqual(['shot.png']);
    expect(names(sorted.texts)).toEqual(['notes.md', 'report.pdf']);
    expect(sorted.refused).toEqual([
      { name: 'mock.psd', reason: 'unsupported' },
      { name: 'archive.zip', reason: 'unsupported' },
    ]);
  });

  it('refuses only what goes past the room left, images and files counted apart', () => {
    const sorted = sortFiles(
      [
        file('a.png', 'image/png'),
        file('b.jpg', 'image/jpeg'),
        file('one.txt', 'text/plain'),
        file('two.ts', ''),
      ],
      { images: 1, texts: 1 },
    );
    expect(names(sorted.images)).toEqual(['a.png']);
    expect(names(sorted.texts)).toEqual(['one.txt']);
    expect(sorted.refused).toEqual([
      { name: 'b.jpg', reason: 'imageLimit' },
      { name: 'two.ts', reason: 'textLimit' },
    ]);
  });

  it('refuses a file over its size by name, and it takes no room', () => {
    const MiB = 1024 * 1024;
    const sorted = sortFiles(
      [
        file('huge.png', 'image/png', 10 * MiB + 1),
        file('ok.png', 'image/png', 10 * MiB),
        file('long.log', 'text/plain', 64 * 1024 + 1),
        file('scan.pdf', 'application/pdf', 10 * MiB + 1),
      ],
      { images: 1, texts: 5 },
    );
    expect(names(sorted.images)).toEqual(['ok.png']);
    expect(sorted.refused).toEqual([
      { name: 'huge.png', reason: 'imageTooLarge' },
      { name: 'long.log', reason: 'textTooLarge' },
      { name: 'scan.pdf', reason: 'pdfTooLarge' },
    ]);
  });

  it('where images are not taken, refuses them and still takes the files', () => {
    const sorted = sortFiles([file('a.png', 'image/png'), file('a.txt', 'text/plain')], {
      images: null,
      texts: 5,
    });
    expect(sorted.images).toEqual([]);
    expect(names(sorted.texts)).toEqual(['a.txt']);
    expect(sorted.refused).toEqual([{ name: 'a.png', reason: 'imagesUnavailable' }]);
  });
});

describe('a picture pasted from the clipboard', () => {
  it('gets a name of its own, numbered after the ones the draft already holds', () => {
    const pasted = namePastedImages(
      [file('image.png', 'image/png'), file('image.png', 'image/png')],
      ['screen.png', 'pasted-image.png'],
    );
    expect(names(pasted)).toEqual(['pasted-image-2.png', 'pasted-image-3.png']);
    expect(pasted[0]?.type).toBe('image/png');
    expect(names(namePastedImages([file('image.jpeg', 'image/jpeg')], []))).toEqual([
      'pasted-image.png',
    ]);
  });

  it('leaves a copied file with a real name, and anything that is not an image, as it is', () => {
    const kept = [file('diagram.png', 'image/png'), file('image.txt', 'text/plain')];
    expect(namePastedImages(kept, [])).toEqual(kept);
  });
});
