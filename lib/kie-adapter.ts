/**
 * Universal Kie.ai Payload Adapter
 * 
 * Automatically formats the request body for any Kie.ai model family:
 * - ByteDance / Seedream / Seedance: requires callBackUrl, image_urls, quality ("basic" | "high"), size ("1K" | "2K"), output_format, nsfw_checker.
 * - Nano Banana: requires image_input, output_format, resolution ("2K"), nsfw_checker.
 * - Flux (Black Forest Labs / Qubico): requires input_urls / image_urls, aspect_ratio, nsfw_checker, no negative_prompt parameter.
 * - GPT Image / Generic Image-to-Image: requires input_urls, negative_prompt, aspect_ratio.
 */

import {
  enforceKiePromptBudget,
  isKieLengthLimitError,
  type KiePromptBudgetResult,
} from './kie-prompt-budget';

export interface KieTaskInputOptions {
  modelId: string;
  prompt: string;
  negativePrompt?: string;
  imageUrls: string[];
  aspectRatio?: string;
  resolution?: string; // '1K' | '2K' | '4K' | '1080p'
  callBackUrl?: string;
  promptLimitOverride?: number;
}

export interface KieTaskPayload {
  model: string;
  callBackUrl: string;
  input: Record<string, any>;
}

function buildPayloadWithBudget(options: KieTaskInputOptions): {
  payload: KieTaskPayload;
  budget: KiePromptBudgetResult;
} {
  const {
    modelId,
    prompt,
    negativePrompt = '',
    imageUrls = [],
    aspectRatio = '3:4',
    resolution = '1K',
    callBackUrl = (process.env.NEXTAUTH_URL || 'https://coutureai.app').replace(/\/+$/, '') + '/api/callback',
  } = options;

  const m = modelId.toLowerCase();

  // Family classification
  const isSeedream = m.includes('seedream') || m.includes('seedance') || m.includes('bytedance');
  const isNanoBanana = m.includes('nano-banana');
  const isFlux = m.includes('flux');
  const isGptImage = m.includes('gpt-image') || m.includes('sunburst');

  // Map model string if needed (e.g. nano-banana-2-1 2k -> nano-banana-2-1)
  let actualModel = modelId;
  if (isNanoBanana) {
    actualModel = 'nano-banana-2-1';
  }

  // Handle negative exclusions:
  // Models like Flux, Nano Banana, and Seedream reject the 'negative_prompt' API parameter,
  // so negative exclusions must be appended directly to the prompt text.
  let finalPrompt = prompt;
  const negativeExclusions = negativePrompt || 'bad anatomy, distorted fabric patterns, unreferenced embroidery, uninvited chest artwork not in swatch, fabricated motifs absent from reference images, hemline border copied to chest drape, floral vines on chest border, widened chest border, patterned upper border, mismatched motifs on back reflection, pattern fabrication, giant enlarged butis, blur, watermark.';

  const inputPayload: Record<string, any> = {
    prompt: finalPrompt,
    aspect_ratio: aspectRatio,
  };

  if (isSeedream) {
    // ByteDance / Seedream 5 Pro & Lite & Flash
    if (!finalPrompt.includes('NEGATIVE EXCLUSIONS')) {
      inputPayload.prompt = `${finalPrompt}\n\nNEGATIVE EXCLUSIONS (STRICTLY FORBIDDEN): ${negativeExclusions}`;
    }
    // Seedream requires 'quality': 'basic' (1K) or 'high' (2K)
    const is2K = resolution.toUpperCase() === '2K' || resolution.toUpperCase() === '4K';
    inputPayload.quality = is2K ? 'high' : 'basic';
    inputPayload.size = is2K ? '2K' : '1K';
    inputPayload.output_format = 'png';
    inputPayload.nsfw_checker = false;

    if (imageUrls.length > 0) {
      inputPayload.image_urls = imageUrls;
    }
  } else if (isNanoBanana) {
    // Google Nano Banana 2.1
    if (!finalPrompt.includes('NEGATIVE EXCLUSIONS')) {
      inputPayload.prompt = `${finalPrompt}\n\nNEGATIVE EXCLUSIONS (STRICTLY FORBIDDEN): ${negativeExclusions}`;
    }
    inputPayload.resolution = '2K';
    inputPayload.output_format = 'png';
    inputPayload.nsfw_checker = false;

    if (imageUrls.length > 0) {
      inputPayload.image_input = imageUrls;
      inputPayload.image_urls = imageUrls;
      inputPayload.input_urls = imageUrls;
    }
  } else if (isFlux) {
    // Flux Pro / Dev / Schnell
    if (!finalPrompt.includes('NEGATIVE EXCLUSIONS')) {
      inputPayload.prompt = `${finalPrompt}\n\nNEGATIVE EXCLUSIONS (STRICTLY FORBIDDEN): ${negativeExclusions}`;
    }
    inputPayload.resolution = resolution || '1K';
    inputPayload.nsfw_checker = false;

    if (imageUrls.length > 0) {
      inputPayload.input_urls = imageUrls;
      inputPayload.image_urls = imageUrls;
    }
  } else {
    // GPT Image 2.5 Sunburst / Generic
    inputPayload.resolution = resolution || '1K';
    if (negativePrompt) {
      inputPayload.negative_prompt = negativePrompt;
    }
    if (imageUrls.length > 0) {
      inputPayload.input_urls = imageUrls;
      inputPayload.image_urls = imageUrls;
    }
  }

  const budget = enforceKiePromptBudget(
    String(inputPayload.prompt || ''),
    actualModel,
    options.promptLimitOverride
  );
  inputPayload.prompt = budget.prompt;

  if (budget.compacted) {
    console.warn(
      `[Kie Prompt Budget] Compacted ${actualModel} prompt (${budget.originalLength} -> ${budget.finalLength} chars, limit ${budget.limit}; stages: ${budget.stagesApplied.join(', ')})`
    );
  }

  return {
    payload: {
      model: actualModel,
      callBackUrl,
      input: inputPayload,
    },
    budget,
  };
}

/**
 * Formats the Kie.ai task payload and enforces the target model's safe prompt budget.
 */
export function buildKieTaskPayload(options: KieTaskInputOptions): KieTaskPayload {
  return buildPayloadWithBudget(options).payload;
}

export interface KieTaskSubmitSuccess {
  ok: true;
  submitText: string;
  submitData: any;
  taskId: string;
  finalPromptLength: number;
  budget: KiePromptBudgetResult;
}

export interface KieTaskSubmitFailure {
  ok: false;
  httpStatus: number;
  error: string;
  code?: number;
  needsKey?: boolean;
  needsCredits?: boolean;
  raw?: any;
}

/**
 * Submits a createTask request to Kie.ai with automatic busy backoff and a single
 * stricter budget-compaction retry if Kie.ai reports a 422 text length error.
 */
export async function submitKieTaskWithBudget(params: {
  taskOptions: KieTaskInputOptions;
  bearerToken: string;
  endpoint?: string;
  maxBusyRetries?: number;
}): Promise<KieTaskSubmitSuccess | KieTaskSubmitFailure> {
  const {
    taskOptions,
    bearerToken,
    endpoint = 'https://api.kie.ai/api/v1/jobs/createTask',
    maxBusyRetries = 3,
  } = params;

  let { payload: kieRequestBody, budget } = buildPayloadWithBudget(taskOptions);
  let busyAttempt = 0;
  let retriedLength = false;

  while (true) {
    let submitRes: Response;
    let submitText = '';

    try {
      submitRes = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${bearerToken}`,
        },
        body: JSON.stringify(kieRequestBody),
      });

      submitText = await submitRes.text();
      console.log(`[Kie.ai] Submit attempt ${busyAttempt + 1} status: ${submitRes.status}`);
    } catch (netErr: any) {
      busyAttempt += 1;
      console.warn(`[Kie.ai] Network error on attempt ${busyAttempt}:`, netErr?.message);
      if (busyAttempt < maxBusyRetries) {
        await new Promise(r => setTimeout(r, busyAttempt * 2000));
        continue;
      }
      throw netErr;
    }

    let submitData: any = null;
    try {
      submitData = JSON.parse(submitText);
    } catch {
      submitData = null;
    }

    // Auto-heal if Kie.ai rejects for text length despite initial budget cap
    if (
      isKieLengthLimitError(submitRes.status, submitText, submitData?.code) &&
      !retriedLength
    ) {
      retriedLength = true;
      const stricterLimit = Math.max(
        4000,
        Math.min(budget.finalLength - 1500, Math.floor(budget.finalLength * 0.85))
      );
      console.warn(
        `[Kie.ai] Prompt length error (status ${submitRes.status}, code ${submitData?.code}). Re-compacting to <= ${stricterLimit} chars and retrying once...`
      );
      const rebuilt = buildPayloadWithBudget({
        ...taskOptions,
        promptLimitOverride: stricterLimit,
      });
      kieRequestBody = rebuilt.payload;
      budget = rebuilt.budget;
      continue;
    }

    if (!submitRes.ok) {
      const isBusy =
        submitRes.status === 429 ||
        submitRes.status === 503 ||
        submitRes.status === 502 ||
        submitText.toLowerCase().includes('busy');
      busyAttempt += 1;
      if (isBusy && busyAttempt < maxBusyRetries) {
        console.warn(`[Kie.ai] Server busy on attempt ${busyAttempt}. Retrying in ${busyAttempt * 2000}ms...`);
        await new Promise(r => setTimeout(r, busyAttempt * 2000));
        continue;
      }
      return {
        ok: false,
        httpStatus: submitRes.status || 500,
        error: `Kie.ai Submit Error (${submitRes.status || 500}): ${submitText}`,
      };
    }

    if (!submitData) {
      return {
        ok: false,
        httpStatus: 500,
        error: `Kie.ai returned non-JSON response: ${submitText}`,
      };
    }

    if (submitData.code && submitData.code !== 200) {
      const rawMsg = submitData.msg || submitData.error || submitText;
      console.error(`[Kie.ai Error] Code ${submitData.code}: ${rawMsg}`);
      let userFriendlyMsg = `Kie.ai Error (${submitData.code}): ${rawMsg}`;
      if (submitData.code === 401) {
        userFriendlyMsg = `Kie.ai API key is expired or invalid. Please configure an active KIE_API_KEY from https://kie.ai/api-key. (Details: ${rawMsg})`;
      } else if (submitData.code === 402) {
        userFriendlyMsg = `Kie.ai account balance is insufficient (Credits depleted). Please top up credits at https://kie.ai/credits to continue generating. (Details: ${rawMsg})`;
      }
      return {
        ok: false,
        httpStatus: 400,
        error: userFriendlyMsg,
        code: submitData.code,
        needsKey: submitData.code === 401,
        needsCredits: submitData.code === 402,
        raw: submitData,
      };
    }

    const taskId =
      submitData?.data?.taskId ||
      submitData?.data?.id ||
      submitData?.data?.task_id ||
      submitData?.task_id ||
      submitData?.id ||
      submitData?.taskId;
    if (!taskId) {
      return {
        ok: false,
        httpStatus: 500,
        error: `No task ID found in Kie.ai response: ${submitText}`,
      };
    }

    return {
      ok: true,
      submitText,
      submitData,
      taskId,
      finalPromptLength: budget.finalLength,
      budget,
    };
  }
}

