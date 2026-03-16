const { BedrockRuntimeClient, ConverseCommand } = require('@aws-sdk/client-bedrock-runtime');

const SYSTEM_PROMPT = [
  'You are the strategy planner for a live autonomous player in a survival game.',
  'You receive room mood from sensors and current board context from the VPS.',
  'Return only valid JSON with no markdown or explanation outside the JSON object.',
  'The JSON schema is:',
  '{',
  '  "strategyMode": "short_snake_case_label",',
  '  "aggression": 0.0-1.0,',
  '  "caution": 0.0-1.0,',
  '  "speed": 0.0-1.0,',
  '  "chaos": 0.0-1.0,',
  '  "laziness": 0.0-1.0,',
  '  "confidence": 0.0-1.0,',
  '  "moveAdvice": "UP|DOWN|LEFT|RIGHT|STAY|null",',
  '  "preferredMoves": ["best", "second_best"],',
  '  "avoidMoves": ["bad_move"],',
  '  "reason": "one short sentence"',
  '}',
  'Prefer survival over score when lives are low or the phase is CHAOS.',
  'Only use the move names UP, DOWN, LEFT, RIGHT, STAY.',
  'Keep the reason under 160 characters.',
].join(' ');

function stripCodeFences(text) {
  return text
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

function extractJsonObject(text) {
  const cleaned = stripCodeFences(text);

  try {
    return JSON.parse(cleaned);
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');

    if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
      throw new Error('Nova response did not contain a JSON object');
    }

    return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
  }
}

function mapBedrockError(err, timeoutMs) {
  if (!err) return new Error('Unknown Bedrock error');

  if (err.name === 'AbortError') {
    return new Error(`Nova timed out after ${timeoutMs}ms`);
  }

  const message = typeof err.message === 'string' ? err.message : String(err);

  if (/Too many tokens per day/i.test(message)) {
    return new Error(
      'Nova daily token quota reached for this model/account. Try a different Nova model or wait for quota reset.',
    );
  }

  if (/ThrottlingException/i.test(message)) {
    return new Error(`Bedrock throttled the request: ${message}`);
  }

  if (/AccessDenied/i.test(message)) {
    return new Error(`Bedrock access denied: ${message}`);
  }

  return new Error(message);
}

class BedrockStrategyClient {
  constructor(options = {}) {
    this.enabled = Boolean(options.enabled);
    this.region = options.region || process.env.AWS_REGION || 'us-east-1';
    this.modelId = options.modelId || process.env.BEDROCK_MODEL_ID || 'us.amazon.nova-lite-v1:0';
    this.timeoutMs = Math.max(500, Number(options.timeoutMs || 2500));
    this.maxOutputTokens = Math.max(64, Number(options.maxOutputTokens || 120));
    this.temperature = Number(options.temperature ?? 0.2);
    this.topP = Number(options.topP ?? 0.9);
    this.client = this.enabled ? new BedrockRuntimeClient({ region: this.region }) : null;
  }

  isEnabled() {
    return Boolean(this.enabled && this.client && this.modelId);
  }

  buildRequest(context) {
    return {
      modelId: this.modelId,
      system: [{ text: SYSTEM_PROMPT }],
      messages: [
        {
          role: 'user',
          content: [
            {
              text: JSON.stringify(context),
            },
          ],
        },
      ],
      inferenceConfig: {
        maxTokens: this.maxOutputTokens,
        temperature: this.temperature,
        topP: this.topP,
      },
    };
  }

  async sendWithTimeout(request) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      return await this.client.send(new ConverseCommand(request), {
        abortSignal: controller.signal,
      });
    } catch (err) {
      throw mapBedrockError(err, this.timeoutMs);
    } finally {
      clearTimeout(timeoutId);
    }
  }

  extractText(response) {
    const content = response?.output?.message?.content || [];
    const text = content
      .filter((item) => typeof item.text === 'string')
      .map((item) => item.text)
      .join('\n')
      .trim();

    if (!text) {
      throw new Error('Nova returned no text output');
    }

    return text;
  }

  async getStrategy(context) {
    if (!this.isEnabled()) {
      throw new Error('Nova client is disabled');
    }

    const response = await this.sendWithTimeout(this.buildRequest(context));
    const outputText = this.extractText(response);
    return extractJsonObject(outputText);
  }
}

module.exports = {
  BedrockStrategyClient,
  SYSTEM_PROMPT,
};
