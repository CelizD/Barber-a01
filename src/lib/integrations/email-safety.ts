export function escapeEmailHtml(value: string): string {
  return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char] ?? char));
}
export function safeEmailSubject(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
}
