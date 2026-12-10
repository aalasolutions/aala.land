// Letters of the words joined, marks left out: "DHA" and "DHS" are two places.
const MIN_EDIT_LENGTH = 4;
// One edit in a longer name leaves its trigram score above the cutoff.
const MAX_EDIT_LENGTH = 40;

// The letters, and the letters with one left out: names within one edit share a key.
export function editKeys(letters: string[]): Set<string> {
  const keys = new Set<string>();
  if (letters.length < MIN_EDIT_LENGTH || letters.length > MAX_EDIT_LENGTH) {
    return keys;
  }
  const text = letters.join('');
  keys.add(text);
  let at = 0;
  for (const letter of letters) {
    keys.add(text.slice(0, at) + text.slice(at + letter.length));
    at += letter.length;
  }
  return keys;
}

// At most one letter inserted, deleted or replaced, or two neighbors swapped.
export function isOneEdit(a: string[], b: string[]): boolean {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start += 1;
  }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const leftA = endA - start;
  const leftB = endB - start;
  if (leftA <= 1 && leftB <= 1) return true;
  return (
    leftA === 2 &&
    leftB === 2 &&
    a[start] === b[start + 1] &&
    a[start + 1] === b[start]
  );
}
