const PATTERNS: Array<[RegExp, string]> = [
  [/sk-[A-Za-z0-9_-]{20,}/g, "sk-***"],
  [/gh[pousr]_[A-Za-z0-9]{20,}/g, "gh*_***"],
  [/AKIA[0-9A-Z]{16}/g, "AKIA***"],
  [/https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/]+/g, "https://hooks.slack.com/services/***"],
  [/https:\/\/discord(?:app)?\.com\/api\/webhooks\/[0-9]+\/[A-Za-z0-9_-]+/g, "https://discord.com/api/webhooks/***"],
  [/xox[baprs]-[A-Za-z0-9-]+/g, "xox*-***"],
  [/AIza[0-9A-Za-z_-]{35}/g, "AIza***"],
  [
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    "[private key redacted]",
  ],
  [
    /-----BEGIN PGP PRIVATE KEY BLOCK-----[\s\S]*?-----END PGP PRIVATE KEY BLOCK-----/g,
    "[private key redacted]",
  ],
  [
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    "[jwt redacted]",
  ],
  [
    /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:)([^@\s/]+)(@)/gi,
    "$1***$3",
  ],
  [/Authorization:[ \t]*([A-Za-z0-9-]+)[ \t]+[^\r\n]*/gi, "Authorization: $1 ***"],
  [/("Authorization"\s*:\s*")([^"]*)(")/gi, "$1***$3"],
  [/('Authorization'\s*:\s*')([^']*)(')/gi, "$1***$3"],
  [
    /(\b[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|ACCESS_KEY|PRIVATE_KEY)[A-Z0-9_]*\s*[:=]\s*["']?)[^\s"',]{6,}/gi,
    "$1***",
  ],
  [
    /(?<=\b(password|passwd|secret|token|api[_-]?key)\b\s*[:=]\s*["']?)[^\s"',]{6,}/gi,
    "***",
  ],
];

export function redactSecrets(text: string): string {
  let value = text;
  for (const [pattern, replacement] of PATTERNS) {
    value = value.replace(pattern, replacement);
  }
  return value;
}
