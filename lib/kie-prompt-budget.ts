/**
 * Overflow-Only Prompt Budget Guard for Kie.ai Image Generation Models.
 *
 * Guarantees prompts never exceed model API limits (e.g. 20,000 chars for
 * Google Nano Banana 2.1 `nano-banana-2-1`, 5,000 chars for Seedream) while
 * leaving every prompt that already fits 100% character-for-character untouched.
 */

export const NANO_BANANA_MAX_CHARS = 20000;
export const NANO_BANANA_SAFE_LIMIT = 19800;
export const SEEDREAM_SAFE_LIMIT = 4900;
export const NEGATIVE_EXCLUSIONS_MARKER = 'NEGATIVE EXCLUSIONS (STRICTLY FORBIDDEN):';

export interface KiePromptBudgetResult {
  prompt: string;
  compacted: boolean;
  originalLength: number;
  finalLength: number;
  limit: number;
  stagesApplied: string[];
}

export function getKiePromptSafeLimit(modelId: string): number {
  const m = (modelId || '').toLowerCase();
  if (m.includes('seedream') || m.includes('seedance') || m.includes('bytedance')) {
    return SEEDREAM_SAFE_LIMIT;
  }
  return NANO_BANANA_SAFE_LIMIT;
}

export function isKieLengthLimitError(
  statusCode: number,
  responseBody: string,
  apiCode?: number
): boolean {
  const bodyLower = (responseBody || '').toLowerCase();
  const is422 = statusCode === 422 || apiCode === 422;
  const mentionsLength =
    bodyLower.includes('text length') ||
    bodyLower.includes('maximum limit') ||
    bodyLower.includes('max length') ||
    bodyLower.includes('too long') ||
    bodyLower.includes('exceed');
  return is422 && mentionsLength;
}

export function dedupeNegativeExclusionsText(negText: string): string {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const rawToken of negText.split(',')) {
    const token = rawToken.trim();
    if (!token) continue;
    const normalized = token.toLowerCase().replace(/\s+/g, ' ');
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    kept.push(token);
  }
  return kept.join(', ');
}

function splitNegativeSection(prompt: string): { head: string; negBody: string | null; negHeader: string } {
  const idx = prompt.indexOf(NEGATIVE_EXCLUSIONS_MARKER);
  if (idx === -1) {
    return { head: prompt, negBody: null, negHeader: '' };
  }
  const head = prompt.slice(0, idx);
  const afterMarker = prompt.slice(idx + NEGATIVE_EXCLUSIONS_MARKER.length);
  return {
    head,
    negHeader: NEGATIVE_EXCLUSIONS_MARKER,
    negBody: afterMarker.trim(),
  };
}

function joinNegativeSection(head: string, negHeader: string, negBody: string | null): string {
  if (negBody === null) return head;
  const cleanHead = head.replace(/\s+$/, '');
  if (!negBody.trim()) return cleanHead;
  return `${cleanHead}\n\n${negHeader} ${negBody.trim()}`;
}

function stripDuplicatePastedDirective(prompt: string): string {
  const scanSectionMarker = '[AI SCAN GROUND TRUTH DIRECTIVE]:';
  const scanSectionIdx = prompt.indexOf(scanSectionMarker);
  if (scanSectionIdx === -1) return prompt;

  const dupHeader = 'AUTHENTIC BUTTI STRUCTURE & SPATIAL DISTRIBUTION DIRECTIVE';
  // Find occurrences outside the immediate line following `[AI SCAN GROUND TRUTH DIRECTIVE]:`
  const officialStart = prompt.indexOf(dupHeader, scanSectionIdx);
  let result = prompt;
  let searchFrom = 0;

  while (true) {
    const idx = result.indexOf(dupHeader, searchFrom);
    if (idx === -1) break;

    const currentOfficialIdx = result.indexOf(dupHeader, result.indexOf(scanSectionMarker));
    if (officialStart !== -1 && idx === currentOfficialIdx) {
      searchFrom = idx + dupHeader.length;
      continue;
    }

    const ruleIdx = result.indexOf('5. REPLICATION RULE', idx);
    let cutEnd = result.length;
    if (ruleIdx !== -1) {
      const afterRuleStart = result.indexOf('\n', ruleIdx);
      const afterBlockBreak =
        afterRuleStart !== -1
          ? result.slice(afterRuleStart).search(/\n\s*\n|\.\s*\n|\.\s*(?=\[|NEGATIVE EXCLUSIONS|Lighting|Pose:|Image \d)/)
          : -1;
      if (afterRuleStart !== -1 && afterBlockBreak !== -1) {
        cutEnd = afterRuleStart + afterBlockBreak;
      } else {
        const dblBreak = result.indexOf('\n\n', ruleIdx);
        if (dblBreak !== -1) cutEnd = dblBreak;
      }
    } else {
      const fallbackEnd = result.indexOf('\n\n', idx);
      if (fallbackEnd !== -1) cutEnd = fallbackEnd;
    }

    result = `${result.slice(0, idx).replace(/\s+$/, '')}${result.slice(cutEnd)}`;
    searchFrom = idx;
  }

  return result.replace(/\n{3,}/g, '\n\n');
}

function stripRedundantScanReplicationRule(prompt: string): string {
  const scanIdx = prompt.indexOf('[AI SCAN GROUND TRUTH DIRECTIVE]:');
  if (scanIdx === -1) return prompt;
  const ruleIdx = prompt.indexOf('5. REPLICATION RULE FOR KIE.AI NANO-BANANA:', scanIdx);
  if (ruleIdx === -1) return prompt;

  const before = prompt.slice(0, ruleIdx);
  const afterRule = prompt.slice(ruleIdx);
  const nextSectionMatch = afterRule.match(/\n(?:\[|Image \d|Pose:|NEGATIVE EXCLUSIONS)/);
  const rest = nextSectionMatch && nextSectionMatch.index !== undefined
    ? afterRule.slice(nextSectionMatch.index)
    : '';
  return `${before.replace(/\s+$/, '')}${rest}`.replace(/\n{3,}/g, '\n\n');
}

function stripDuplicateDynamicMotifsSubset(prompt: string): string {
  // Only remove the shorter 2. AUTHENTIC DETECTED MOTIFS bullet lines if the richer
  // 3. VERIFIED BODY MOTIFS block from [AI SCAN GROUND TRUTH DIRECTIVE] is also present.
  const scanIdx = prompt.indexOf('[AI SCAN GROUND TRUTH DIRECTIVE]:');
  if (scanIdx === -1) return prompt;
  const verifiedSection = prompt.slice(scanIdx);
  if (!/3\.\s*VERIFIED BODY MOTIFS[^\n]*\n\s*•/.test(verifiedSection)) {
    return prompt;
  }

  const head = prompt.slice(0, scanIdx);
  const updatedHead = head.replace(
    /2\.\s*AUTHENTIC DETECTED MOTIFS[\s\S]*?(?=\n-\s*MOTIF FIDELITY DIRECTIVE:|\n3\.\s*ALL-OVER)/,
    '2. AUTHENTIC DETECTED MOTIFS: Match all verified motifs in [AI SCAN GROUND TRUTH DIRECTIVE].\n'
  );
  return `${updatedHead}${verifiedSection}`;
}

function trimNegativeExclusionsTail(
  prompt: string,
  targetLimit: number,
  floorChars: number
): string {
  const { head, negBody, negHeader } = splitNegativeSection(prompt);
  if (!negBody) return prompt;

  const cleanHead = head.replace(/\s+$/, '');
  const overhead = cleanHead.length + 2 + negHeader.length + 1;
  const allowedNegLen = Math.max(floorChars, targetLimit - overhead);
  if (negBody.length <= allowedNegLen) return prompt;

  const tokens = negBody.split(',').map(t => t.trim()).filter(Boolean);
  const kept: string[] = [];
  let runningLen = 0;

  for (const token of tokens) {
    const nextLen = runningLen === 0 ? token.length : runningLen + 2 + token.length;
    if (nextLen > allowedNegLen && kept.length > 0) {
      break;
    }
    kept.push(token);
    runningLen = nextLen;
  }

  return joinNegativeSection(cleanHead, negHeader, kept.join(', '));
}

const REDUNDANT_CROSS_SECTION_LINE_PREFIXES = [
  '8. MANDATORY BLOUSE FIDELITY & UNIFORM SILHOUETTE',
  '- REAR PALLU BENCHMARK (THE PALLU CASCADE STANDARD):',
  '- FRONT DRAPE BENCHMARK (THE CLASSIC FRONT STAND STANDARD):',
  '5. LOWER SKIRT & PALLU BORDER FIDELITY:',
  '- UNIFORM MOTIF SIZING & RESOLUTION:',
  '- WIDE AIRY NEGATIVE SPACING:',
  '- STRICT UNIFORM BUTTI SCALE (CHEST VS PLEATS 1:1 LOCK):',
  '3. ALL-OVER CONTINUITY TO THE FOLDED EDGE',
];

function stripRedundantFidelityLinesUntilFit(prompt: string, limit: number): string {
  const { head, negBody, negHeader } = splitNegativeSection(prompt);
  const hasDedicatedBlouseManifest = /Image \d+\s*=\s*blouse fabric/i.test(head);
  const lines = head.split('\n');
  let current = prompt;

  for (const prefix of REDUNDANT_CROSS_SECTION_LINE_PREFIXES) {
    if (current.length <= limit) break;
    if (prefix.startsWith('8. MANDATORY BLOUSE') && !hasDedicatedBlouseManifest) {
      continue;
    }
    const filtered = lines.filter(line => !line.trimStart().startsWith(prefix));
    if (filtered.length !== lines.length) {
      lines.length = 0;
      lines.push(...filtered);
      current = joinNegativeSection(lines.join('\n'), negHeader, negBody).replace(/\n{3,}/g, '\n\n');
    }
  }
  return current;
}

function hardCapPromptToLimit(prompt: string, limit: number): string {
  if (prompt.length <= limit) return prompt;

  const { head, negBody, negHeader } = splitNegativeSection(prompt);
  if (negBody && negBody.length > 0) {
    const cleanHead = head.replace(/\s+$/, '');
    const overhead = cleanHead.length + 2 + negHeader.length + 1;
    // If trimming remaining negatives gets us under the cap while keeping at least 200 chars, do that first.
    if (limit - overhead >= 200) {
      const trimmedNegOnly = trimNegativeExclusionsTail(prompt, limit, Math.min(200, limit - overhead));
      if (trimmedNegOnly.length <= limit) return trimmedNegOnly;
    }
    // Otherwise keep a tight tail of priority negatives and trim only the middle overflow.
    const trimmed = trimNegativeExclusionsTail(prompt, cleanHead.length + 280, 250);
    if (trimmed.length <= limit) return trimmed;
    const parts = splitNegativeSection(trimmed);
    const negPart = parts.negBody ? `\n\n${parts.negHeader} ${parts.negBody}` : '';
    const maxHeadLen = Math.max(200, limit - negPart.length - 4);
    const sliced = parts.head.slice(0, maxHeadLen);
    const lastBreak = Math.max(sliced.lastIndexOf('\n'), sliced.lastIndexOf('. '), sliced.lastIndexOf(' '));
    const safeHead = (lastBreak > maxHeadLen * 0.7 ? sliced.slice(0, lastBreak) : sliced).trimEnd();
    const bounded = `${safeHead}\n${negPart}`;
    return bounded.length <= limit ? bounded : bounded.slice(0, limit);
  }

  const sliced = prompt.slice(0, Math.max(100, limit - 3));
  const lastBreak = Math.max(sliced.lastIndexOf('\n'), sliced.lastIndexOf('. '), sliced.lastIndexOf(' '));
  const safe = (lastBreak > sliced.length * 0.7 ? sliced.slice(0, lastBreak) : sliced).trimEnd();
  return `${safe}...`.slice(0, limit);
}

/**
 * Enforces Kie.ai's model prompt character limit strictly on overflow.
 * Prompts already within `limit` are returned untouched.
 */
export function enforceKiePromptBudget(
  rawPrompt: string,
  modelId: string,
  overrideLimit?: number
): KiePromptBudgetResult {
  const limit = Math.max(500, overrideLimit ?? getKiePromptSafeLimit(modelId));
  const originalLength = rawPrompt.length;

  if (originalLength <= limit) {
    return {
      prompt: rawPrompt,
      compacted: false,
      originalLength,
      finalLength: originalLength,
      limit,
      stagesApplied: [],
    };
  }

  let current = rawPrompt;
  const stagesApplied: string[] = [];

  const applyStage = (name: string, transform: (text: string) => string) => {
    if (current.length <= limit) return;
    const next = transform(current);
    if (next !== current && next.length < current.length) {
      current = next;
      stagesApplied.push(name);
    }
  };

  // Stage 1: Exact deduplication of negative keywords (zero semantic change)
  applyStage('dedupe_negatives', (text) => {
    const { head, negBody, negHeader } = splitNegativeSection(text);
    if (!negBody) return text;
    return joinNegativeSection(head, negHeader, dedupeNegativeExclusionsText(negBody));
  });

  // Stage 2: Remove accidentally double-pasted swatch directive & generic scan boilerplate
  applyStage('strip_duplicate_pasted_directive', stripDuplicatePastedDirective);
  applyStage('strip_redundant_scan_replication_rule', stripRedundantScanReplicationRule);

  // Stage 3: Collapse shorter duplicate motif list when [AI SCAN] has the full verified table
  applyStage('strip_duplicate_dynamic_motifs_subset', stripDuplicateDynamicMotifsSubset);

  // Stage 4: Trim trailing generic negative keywords while keeping priority saree negatives
  applyStage('trim_negative_exclusions_tail', (text) => trimNegativeExclusionsTail(text, limit, 850));

  // Stage 5: Collapse excessive whitespace and drop redundant cross-pose restatements if still over
  applyStage('collapse_blank_lines', (text) => text.replace(/\n{3,}/g, '\n\n'));
  applyStage('compact_redundant_fidelity_lines', (text) => stripRedundantFidelityLinesUntilFit(text, limit));

  // Stage 6: Deeper negative trim & mathematical hard cap guarantee
  applyStage('trim_negative_exclusions_deep', (text) => trimNegativeExclusionsTail(text, limit, 300));
  applyStage('hard_cap_prompt', (text) => hardCapPromptToLimit(text, limit));

  return {
    prompt: current,
    compacted: true,
    originalLength,
    finalLength: current.length,
    limit,
    stagesApplied,
  };
}
