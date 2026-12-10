/**
 * Personalisation tags a church can put in a message. {name} is the member's FIRST name (the friendly default);
 * {first_name} and {full_name} let a church choose exactly which; {church} is handled by the caller.
 * Titles: {title} is the member's title on their profile (Rev., Elder, Deaconess); {title_name} is the title with the
 * first name ("Elder Kofi"), and {title_full_name} the title with the full name ("Elder Kofi Mensah"). Someone with
 * no title just gets their name, so "Dear {title_name}" never reads "Dear  Kofi".
 * Case and an optional space or underscore are both accepted (so {First Name} and {full_name} both work).
 */
const NAME_TAG = /\{\s*(name|first[_\s]?name|full[_\s]?name|title|title[_\s]?name|title[_\s]?full[_\s]?name)\s*\}/i;

export function hasNameTag(text: string): boolean {
  return NAME_TAG.test(text);
}

export function fillNameTags(text: string, p: { firstName?: string | null; fullName?: string | null; title?: string | null }): string {
  const first = (p.firstName || p.fullName || "").trim() || "there";
  const full = (p.fullName || p.firstName || "").trim() || "there";
  const title = (p.title || "").trim();
  const withTitle = (n: string) => (title && n !== "there" ? `${title} ${n}` : n);
  return text
    .replace(/\{\s*title[_\s]?full[_\s]?name\s*\}/gi, withTitle(full))
    .replace(/\{\s*title[_\s]?name\s*\}/gi, withTitle(first))
    .replace(/\{\s*title\s*\}/gi, title)
    .replace(/\{\s*first[_\s]?name\s*\}/gi, first)
    .replace(/\{\s*full[_\s]?name\s*\}/gi, full)
    .replace(/\{\s*name\s*\}/gi, first)
    .replace(/[ \t]{2,}/g, " ");
}
