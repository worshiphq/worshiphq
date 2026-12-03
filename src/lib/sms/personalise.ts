/**
 * Personalisation tags a church can put in a message. {name} is the member's FIRST name (the friendly default);
 * {first_name} and {full_name} let a church choose exactly which; {church} is handled by the caller.
 * Case and an optional space or underscore are both accepted (so {First Name} and {full_name} both work).
 */
const NAME_TAG = /\{\s*(name|first[_\s]?name|full[_\s]?name)\s*\}/i;

export function hasNameTag(text: string): boolean {
  return NAME_TAG.test(text);
}

export function fillNameTags(text: string, p: { firstName?: string | null; fullName?: string | null }): string {
  const first = (p.firstName || p.fullName || "").trim() || "there";
  const full = (p.fullName || p.firstName || "").trim() || "there";
  return text
    .replace(/\{\s*first[_\s]?name\s*\}/gi, first)
    .replace(/\{\s*full[_\s]?name\s*\}/gi, full)
    .replace(/\{\s*name\s*\}/gi, first);
}
