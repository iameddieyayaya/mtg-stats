import { saveScoringRules } from './store';
import { COUNT_ROLES, SCORED_ROLES, normalizeTag, type Mappings, type ScoringRules, type TagColumn, type WeightedTag } from './types';

function parseRole(form: FormData, role: TagColumn, scored: boolean): WeightedTag[] | string {
  const input = form.get(`${scored ? 'score' : 'tag'}:${role}`);
  const rules: WeightedTag[] = [];
  const seen = new Set<string>();
  const sizeError = `${role}: use 1–30 distinct tags.`;
  for (const line of (typeof input === 'string' ? input : '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const separator = scored ? line.lastIndexOf('=') : -1;
    if (scored && separator < 0) return `${role}: write each rule as Tag = points.`;
    const tag = (scored ? line.slice(0, separator) : line).trim();
    if (!tag || tag.length > 100 || /\p{Cc}/u.test(tag)) return `${role}: tags must have 1–100 characters and no control characters.`;
    const key = normalizeTag(tag);
    if (seen.has(key)) return `${role}: duplicate tag “${tag}”.`;
    if (rules.length === 30) return sizeError;
    let weight = 1;
    if (scored) {
      const points = line.slice(separator + 1).trim();
      weight = Number(points);
      if (!/^[+-]?(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(points) || !Number.isFinite(weight) || weight < 0 || weight > 100) {
        return `${role}: points must be 0 to 100 with at most two decimal places.`;
      }
    }
    seen.add(key);
    rules.push({ tag, weight });
  }
  return rules.length ? rules : sizeError;
}

// Auth is checked by the owner action. No settings are written until every field is valid.
export async function saveScoringForm(form: FormData): Promise<string | null> {
  const rules = {} as ScoringRules;
  const counts = {} as Pick<Mappings, (typeof COUNT_ROLES)[number]>;
  for (const role of SCORED_ROLES) {
    const parsed = parseRole(form, role, true);
    if (typeof parsed === 'string') return parsed;
    rules[role] = parsed;
  }
  for (const role of COUNT_ROLES) {
    const parsed = parseRole(form, role, false);
    if (typeof parsed === 'string') return parsed;
    counts[role] = parsed.map(({ tag }) => tag);
  }
  await saveScoringRules(rules, counts);
  return null;
}
