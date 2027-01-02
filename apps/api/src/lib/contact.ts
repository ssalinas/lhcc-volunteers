/**
 * Who gets email about a volunteer. A child often shares a parent's address, but `user.email`
 * must be unique (it's how people sign in), so a child without their own address gets a
 * placeholder there and is reached through `parentEmail`.
 */

// `.invalid` is reserved (RFC 2606), so nothing can ever be delivered to it.
const PLACEHOLDER_DOMAIN = '@no-email.invalid';

export function placeholderEmail(id: string) {
  return `${id.toLowerCase()}${PLACEHOLDER_DOMAIN}`;
}

export function isPlaceholderEmail(email: string) {
  return email.toLowerCase().endsWith(PLACEHOLDER_DOMAIN);
}

/** The volunteer's own address, or null if they don't have one. Use this anywhere an email is shown. */
export function ownEmail(email: string): string | null {
  return isPlaceholderEmail(email) ? null : email;
}

export interface Contactable {
  email: string;
  parentEmail: string | null;
}

/** Every address that should hear about this volunteer: their own, then their parent's. */
export function addressesFor(u: Contactable): string[] {
  const all = [ownEmail(u.email), u.parentEmail].filter((a): a is string => !!a);
  return [...new Set(all.map((a) => a.toLowerCase()))];
}

/**
 * Groups volunteers by the address their email goes to, so a parent gets one message covering
 * themselves and their children rather than several.
 */
export function groupByAddress<T>(items: T[], contactOf: (item: T) => Contactable): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    for (const address of addressesFor(contactOf(item))) {
      const group = groups.get(address) ?? [];
      group.push(item);
      groups.set(address, group);
    }
  }
  return groups;
}

/** True when `address` is this volunteer's own, false when it reaches them via a parent. */
export function isOwnAddress(u: Contactable, address: string) {
  return ownEmail(u.email)?.toLowerCase() === address.toLowerCase();
}
