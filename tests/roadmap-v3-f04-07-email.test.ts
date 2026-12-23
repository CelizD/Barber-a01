import { describe, it, expect } from 'vitest';
import { escapeEmailHtml, safeEmailSubject } from '../src/lib/integrations/email-safety';
describe('email safety', () => {
  it('escapes markup', () => expect(escapeEmailHtml('<img src="x">')).toBe('&lt;img src=&quot;x&quot;&gt;'));
  it('escapes ampersands and apostrophes', () => expect(escapeEmailHtml("A&B's")).toBe('A&amp;B&#39;s'));
  it('preserves normal Spanish text', () => expect(escapeEmailHtml('Tu cita está lista')).toBe('Tu cita está lista'));
  it('removes subject control characters', () => expect(safeEmailSubject('Hola\r\nBcc:\u0000x')).toBe('Hola  Bcc: x'));
});
