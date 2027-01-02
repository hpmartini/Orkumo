// @vitest-environment jsdom
/* global document, window, Event */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { keepFocusFromHiddenFrames } from '../utils/hiddenFrameFocus';

let stop;
let field;
let frame;
beforeEach(() => {
  document.body.innerHTML = '<textarea></textarea><iframe tabindex="0"></iframe>';
  field = document.querySelector('textarea');
  frame = document.querySelector('iframe');
  stop = keepFocusFromHiddenFrames();
  field.focus();
});
afterEach(() => stop());
// what the browser does when a page inside the frame calls window.focus()
const frameTakesFocus = (visible) => {
  frame.checkVisibility = () => visible;
  frame.focus();
  window.dispatchEvent(new Event('blur'));
};

it('a frame nobody sees does not keep the keyboard', async () => {
  frameTakesFocus(false);
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(document.activeElement).toBe(field);
});

it('a frame on screen may have it, and a window in the background is left alone', async () => {
  frameTakesFocus(true);
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(document.activeElement).toBe(frame);
  field.focus();
  window.dispatchEvent(new Event('blur'));
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(document.activeElement).toBe(field);
});
