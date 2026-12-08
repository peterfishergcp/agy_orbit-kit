/**
 * Deterministic Static Security Pre-Screen for Submitted SKILL.md Bundles (`scanner.mjs`)
 *
 * Runs synchronously on every `POST /api/skills/submit` before a submission can enter
 * the Admin Center Approval Queue. Blocking findings prevent approval (`passed: false`).
 */

const SKILL_SLUG_RE = /^[a-z][a-z0-9-]{2,48}$/;
const MAX_SKILL_BYTES = 128 * 1024;
const ALLOWED_CLASSIFICATIONS = new Set(['zone-1-public', 'zone-2-internal']);

const BLOCKING_RULES = [
  { id: 'SEC-001', label: 'Private key material detected', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/ },
  { id: 'SEC-002', label: 'Google API key pattern detected', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: 'SEC-003', label: 'GitHub token pattern detected', re: /\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{20,}\b/ },
  { id: 'SEC-004', label: 'Pipe-to-shell remote execution pattern', re: /(?:curl|wget)[^\n`|]{0,220}\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b/i },
  { id: 'SEC-005', label: 'PowerShell Invoke-Expression remote pattern', re: /\b(?:iwr|Invoke-WebRequest|Invoke-RestMethod)[^\n`|]{0,220}\|\s*(?:iex|Invoke-Expression)\b/i },
  { id: 'SEC-006', label: 'Primitive IAM role grant (owner/editor)', re: /--role(?:=|\s+)['"]?roles\/(?:owner|editor)\b/i },
  { id: 'SEC-007', label: 'Unauthenticated Cloud Run deployment flag', re: /--allow-unauthenticated\b/i },
  { id: 'SEC-008', label: 'Dynamic code execution sink', re: /\b(?:new\s+Function|eval)\s*\(/ },
  { id: 'SEC-009', label: 'Unsafe DOM HTML injection sink', re: /\.(?:innerHTML|outerHTML)\s*=|\binsertAdjacentHTML\s*\(|\bdocument\.write\s*\(/ },
  { id: 'SEC-010', label: 'Internal corporate link leak', re: /\bhttps?:\/\/(?:goto|go|moma|b|cl)\.corp\.google\.com\b/i },
  { id: 'SEC-011', label: 'Null byte or raw HTML script tag in Markdown', re: /\u0000|<script\b/i },
];

const WARNING_RULES = [
  { id: 'WARN-001', label: 'References subprocess execution; requires IT reviewer sign-off', re: /\b(?:child_process|execSync|subprocess\.Popen)\b/ },
  { id: 'WARN-002', label: 'Mentions spreadsheet/CSV input; confirm formula-injection neutralization', re: /\b(?:\.xlsx|\.csv|Google Sheets)\b/i },
];

function extractFrontmatter(markdown) {
  const m = String(markdown || '').match(/^---\r?\n([\s\S]{1,4096}?)\r?\n---\r?\n([\s\S]*)$/);
  if (!m) return null;
  const fm = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([a-zA-Z0-9_-]{1,32}):\s*(.+)$/);
    if (kv) {
      fm[kv[1].trim()] = kv[2].trim().replace(/^['"]|['"]$/g, '');
    }
  }
  return { frontmatter: fm, body: m[2].trim() };
}

export function scanSkillSubmission(input) {
  const src = input && typeof input === 'object' ? input : {};
  const blocking = [];
  const warnings = [];

  const slug = typeof src.slug === 'string' ? src.slug.trim().toLowerCase() : '';
  const title = typeof src.title === 'string' ? src.title.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80) : '';
  const department = typeof src.department === 'string' ? src.department.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 60) : '';
  const classification = typeof src.dataClassification === 'string' ? src.dataClassification.trim() : 'zone-1-public';
  const markdown = typeof src.skillMarkdown === 'string' ? src.skillMarkdown : '';

  if (!SKILL_SLUG_RE.test(slug)) {
    blocking.push({ id: 'VAL-001', label: 'Skill slug must match /^[a-z][a-z0-9-]{2,48}$/' });
  }
  if (title.length < 3) {
    blocking.push({ id: 'VAL-002', label: 'Skill title must be 3-80 characters' });
  }
  if (department.length < 2) {
    blocking.push({ id: 'VAL-003', label: 'Department name must be 2-60 characters' });
  }
  if (!ALLOWED_CLASSIFICATIONS.has(classification)) {
    blocking.push({ id: 'VAL-004', label: 'dataClassification must be zone-1-public or zone-2-internal' });
  }
  const byteLen = Buffer.byteLength(markdown, 'utf-8');
  if (byteLen < 40 || byteLen > MAX_SKILL_BYTES) {
    blocking.push({ id: 'VAL-005', label: `SKILL.md must be between 40 and ${MAX_SKILL_BYTES} bytes` });
  }

  const parsed = extractFrontmatter(markdown);
  if (!parsed || !parsed.frontmatter.name || !parsed.frontmatter.description) {
    blocking.push({ id: 'VAL-006', label: 'SKILL.md must begin with valid YAML frontmatter containing name and description' });
  } else if (slug && parsed.frontmatter.name !== slug) {
    blocking.push({ id: 'VAL-007', label: 'YAML frontmatter name must exactly match submitted slug' });
  } else if (parsed.body.length < 20) {
    blocking.push({ id: 'VAL-008', label: 'SKILL.md instruction body is too short' });
  }

  for (const rule of BLOCKING_RULES) {
    if (rule.re.test(markdown)) {
      blocking.push({ id: rule.id, label: rule.label });
    }
  }
  for (const rule of WARNING_RULES) {
    if (rule.re.test(markdown)) {
      warnings.push({ id: rule.id, label: rule.label });
    }
  }

  return {
    passed: blocking.length === 0,
    blocking,
    warnings,
    scannedAt: new Date().toISOString(),
    bytes: byteLen,
    normalized: {
      slug,
      title,
      department,
      dataClassification: classification,
      description: parsed && parsed.frontmatter.description ? parsed.frontmatter.description.slice(0, 260) : '',
      skillMarkdown: markdown,
    },
  };
}
