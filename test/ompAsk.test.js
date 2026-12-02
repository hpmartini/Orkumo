import { describe, it, expect } from 'vitest';
import { askQuestion } from '../server/services/ompAsk.js';

describe('the question an omp ask asks', () => {
  it('the first field of the form: its label, the legend of its fieldset or its name', () => {
    expect(
      askQuestion(`<form>
  <fieldset>
    <legend>Welche Farbe?</legend>
    <label><input type="radio" name="farbe" value="Rot"> Rot</label>
  </fieldset>
  <label>Notiz? <input type="text" name="notiz" placeholder="optional"></label>
</form>`)
    ).toBe('Welche Farbe?');
    expect(askQuestion('<form><label>Notiz? <input type="text" name="notiz"></label></form>')).toBe(
      'Notiz?'
    );
    expect(askQuestion('<form><input type="radio" name="farbe"></form>')).toBe('farbe');
    expect(askQuestion('<form></form>')).toBeNull();
    expect(askQuestion('')).toBeNull();
  });
});
