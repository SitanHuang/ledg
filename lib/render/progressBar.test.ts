import { describe, expect, it } from 'vitest';
import { ProgressBar } from './progressBar.ts';

// eslint-disable-next-line no-control-regex
const plain = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, '');
const ascii = (bar: ProgressBar, lightTerminal = false) => plain(bar.render({ target: 'ascii', colorSpace: 'rgb', lightTerminal }));
const html = (bar: ProgressBar) => bar.render({ target: 'html' });

describe('ProgressBar', () => {
  it('is as wide as asked', () => {
    expect(new ProgressBar(13, 0.5, 'green').displayWidth).toBe(13);
    expect([...ascii(new ProgressBar(13, 0.37, 'green', 0.5))]).toHaveLength(13);
  });

  it.each([
    [0, '    '],
    [0.5, '██  '],
    [1, '████'],
    [1 / 32, '▏   '], // an eighth of a cell
    [0.3, '█▎  '], // 9.6 eighths round to 10
    [0.99, '████'], // 31.7 eighths round to 32
    [0.124, '▌   '],
  ])('fills %d of the bar in eighths of a cell', (ratio, expected) => {
    expect(ascii(new ProgressBar(4, ratio, 'green'))).toBe(expected);
  });

  it.each([
    [1.7, '████'],
    [-0.5, '    '],
    [Infinity, '████'],
    [-Infinity, '    '],
    [NaN, '    '],
  ])('clamps a ratio of %d', (ratio, expected) => {
    expect(ascii(new ProgressBar(4, ratio, 'red'))).toBe(expected);
    expect(html(new ProgressBar(4, ratio, 'red'))).toBe(expected.replace(/█/g, '#').replace(/ /g, '_'));
  });

  it.each([
    [0.25, 0.5, '█ │ '], // on the track
    [1, 0.5, '██│█'], // on the fill
    [0.3, 0.1, '│▎  '], // on the fill, before the partial cell
    [0.3, 0.3, '█│  '], // in place of the partial cell
    [0, 0, '│   '],
    [0, 1, '   │'], // the end stays inside the bar
    [0, 1.5, '   │'],
    [0, -0.2, '│   '],
  ])('draws a marker over a bar filled to %d, at %d', (ratio, marker, expected) => {
    expect(ascii(new ProgressBar(4, ratio, 'green', marker))).toBe(expected);
  });

  it('draws the same characters on light terminals', () => {
    expect(ascii(new ProgressBar(4, 0.3, 'green', 0.75), true)).toBe('█▎ │');
  });

  it.each([
    [0.35, undefined, '####______'], // 3.5 cells round to 4
    [0.5, 0.5, '#####|____'],
    [0, 0.95, '_________|'],
    [1, 0, '|#########'],
  ])('writes "#" and "_" for HTML, filled to %d with a marker at %s', (ratio, marker, expected) => {
    expect(html(new ProgressBar(10, ratio, 'green', marker))).toBe(expected);
  });

  it('writes nothing for CSV', () => {
    expect(new ProgressBar(10, 0.5, 'green', 0.5).render({ target: 'csv' })).toBe('');
  });
});
