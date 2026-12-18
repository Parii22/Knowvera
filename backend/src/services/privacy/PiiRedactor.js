const PII_PATTERNS = [
  {
    type: 'email',
    regex: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
    replacement: '[REDACTED_EMAIL]',
  },
  {
    type: 'phone',
    regex: /(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)|\d{2,4})[\s.-]?\d{3,4}[\s.-]?\d{3,4}\b/g,
    replacement: '[REDACTED_PHONE]',
  },
  {
    type: 'ssn',
    regex: /\b\d{3}-\d{2}-\d{4}\b/g,
    replacement: '[REDACTED_SSN]',
  },
  {
    type: 'payment_card',
    regex: /\b(?:\d[ -]*?){13,16}\b/g,
    replacement: '[REDACTED_CARD]',
  },
  {
    type: 'ipv4',
    regex: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
    replacement: '[REDACTED_IP]',
  },
];

/**
 * Redacts common PII patterns from ticket subjects before persistence or external AI calls.
 * Note: Heuristic pattern matching cannot guarantee 100% anonymization; human review remains essential.
 */
export function redactPii(text) {
  let redacted = String(text ?? '');
  const flags = new Set();

  for (const rule of PII_PATTERNS) {
    rule.regex.lastIndex = 0;
    if (rule.regex.test(redacted)) {
      flags.add(rule.type);
      rule.regex.lastIndex = 0;
      redacted = redacted.replace(rule.regex, rule.replacement);
    }
  }

  return {
    redactedText: redacted.trim(),
    piiFlags: Array.from(flags),
    hasPii: flags.size > 0,
  };
}

export function normalizeSubject(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/\[redacted_[a-z_]+\]/gi, ' ')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
