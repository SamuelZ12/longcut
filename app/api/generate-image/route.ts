import { errorMessage } from '@/lib/error-message';
import { formatCount } from '@/lib/utils';
import { requestUser } from '@/lib/request-identity';
import { NextRequest, NextResponse } from 'next/server';
import { apiError, requestFields } from '@/lib/api-error';
import { rethrowUnavailable, dependencyUnavailable } from '@/lib/dependency-unavailable';
import { z } from 'zod';
import { transcriptSchema } from '@/lib/validation';
import { createClient } from '@/lib/supabase/server';
import { withSecurity, SECURITY_PRESETS } from '@/lib/security-middleware';
import { hasUnlimitedVideoAllowance } from '@/lib/access-control';
import {
  canGenerateImage,
  consumeImageCreditAtomic,
  IMAGE_TIER_LIMITS,
} from '@/lib/subscription-manager';
import { imageStyles } from '@/lib/schemas';

type ImageStyle = keyof typeof imageStyles;

const requestSchema = z.object({
  videoId: z.string().min(5),
  transcript: transcriptSchema,
  videoTitle: z.string().optional(),
  videoAuthor: z.string().optional(),
  aspectRatio: z
    .enum(['1:1', '2:3', '3:2', '3:4', '4:3', '9:16', '16:9', '21:9'])
    .default('9:16'),
  style: z.enum(Object.keys(imageStyles) as ImageStyle[]).default('neo-brutalism'),
});

type ImageRequest = z.infer<typeof requestSchema>;
type ImageData = { mimeType?: string; data?: string };
type ImagePart = { inlineData?: ImageData; inline_data?: ImageData };

const stylePrompts: Record<ImageStyle, string> = {
  'neo-brutalism':
    'Use heavy ~3px black outlines around every container, hard black offset shadows (no blur), an off-white canvas with blocks of mustard yellow, cornflower blue, and seafoam green. Headings are heavy, all-caps geometric sans. Buttons and cards are sharp rectangles with raw, functional presence.',
  glass:
    'Photorealistic futuristic glassmorphism: a transparent bezel-less handheld device in a realistic hand, dramatic low-key lighting on a black void. Neon rim light magenta-to-amber, crisp sans UI showing video title and channel, insights/takeaways readable beneath. The device glow should light the fingers.',
  'vintage-revival-editorial':
    'Warm cream paper background with soft charcoal ink, subtle film grain. Typography is high-contrast serif (Editorial New vibe), centered tight-kerning Title Case headlines for an authoritative editorial look.',
  'dark-mode-botanical':
    'True black backdrop with crisp white/grey monospaced text laid out like a code grid. Accents of dusty rose, cream, sage green, burnished gold in an embroidered/tapestry floral motif anchored bottom-left. Tech-noir meets cottagecore: lots of negative space, raw neo-brutalist layout balance.',
};

const modelUsed = process.env.GEMINI_IMAGE_MODEL?.trim() || 'gemini-3-pro-image-preview';
const imageSize = '1K';
const { free, pro } = IMAGE_TIER_LIMITS;

function buildPrompt({ transcript, videoTitle, videoAuthor, style, aspectRatio }: ImageRequest) {
  const context = [videoTitle && `Video: "${videoTitle}"`, videoAuthor && `Channel: ${videoAuthor}`];
  return [
    'Generate a highly shareable social media infographic based on this YouTube video transcript, summarizing the top insights and takeaways.',
    'Include the video title and channel name in the graphics. In a corner of the image, include the elegant label "Made with longcut.ai".',
    `Target aspect ratio ${aspectRatio}.`,
    `Apply the "${imageStyles[style]}" style: ${stylePrompts[style]}`,
    ...context.filter(Boolean),
    '',
    transcript.map(segment => segment.text.trim()).filter(Boolean).join('\n'),
  ].join('\n');
}

async function generateImage(input: ImageRequest, apiKey: string, signal: AbortSignal) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${modelUsed}:generateContent`;
  signal.throwIfAborted();
  const response = await fetch(endpoint, {
    // Workers reject redirect: 'error'. An unfollowed redirect fails the response.ok check.
    method: 'POST', signal, redirect: 'manual',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: buildPrompt(input) }] }],
      generationConfig: {
        temperature: 0.35,
        responseModalities: ['IMAGE'],
        imageConfig: { aspectRatio: input.aspectRatio, imageSize },
      },
    }),
  });

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    console.error('Image provider returned HTTP', response.status);
    throw new Error('Image generation failed');
  }
  const data = await response.json();
  const parts: ImagePart[] = data?.candidates?.[0]?.content?.parts ?? data?.contents?.[0]?.parts ?? [];
  const part = parts.find(p => p?.inlineData?.data || p?.inline_data?.data);
  if (!part) throw new Error('Gemini returned no image data');
  const image = part.inlineData ?? part.inline_data;
  if (!image?.data) throw new Error('Gemini image payload was empty');
  return `data:${image.mimeType ?? 'image/png'};base64,${image.data}`;
}

function denied({ tier, resetAt, baseRemaining }: Awaited<ReturnType<typeof canGenerateImage>>['stats'], reason: string) {
  return NextResponse.json({
    error: 'Monthly image limit reached',
    message: tier === 'free'
      ? `You've used your ${formatCount(free, 'free image generation')} this month. Upgrade to Pro for ${pro} per month.`
      : 'You have used your Pro allowance. Please wait for your next billing cycle to reset.',
    tier, remaining: baseRemaining, resetAt, reason,
  }, { status: 429 });
}

async function handler(req: NextRequest) {
  try {
    const parsed = requestSchema.safeParse(await requestFields(req));
    if (!parsed.success) return apiError(400, 'Invalid request', parsed.error.format());

    const { videoId, aspectRatio, style } = parsed.data;
    const client = await createClient();
    const user = await requestUser(client);
    if (!user) {
      return NextResponse.json({
        error: 'Sign in to generate images',
        message: `Create a free account to get ${formatCount(free, 'image generation')} per month, or upgrade to Pro for ${pro} per month.`,
        requiresAuth: true,
      }, { status: 401 });
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) return apiError(500, 'Gemini API key missing. Set GEMINI_API_KEY.');

    const decision = hasUnlimitedVideoAllowance(user) ? null : await canGenerateImage(user.id, { client });
    if (decision && !decision.allowed) return denied(decision.stats, decision.reason);

    const imageUrl = await generateImage(parsed.data, apiKey, req.signal);
    req.signal.throwIfAborted();
    let remaining = null;
    if (decision) {
      const credit = await consumeImageCreditAtomic({
        userId: user.id, youtubeId: videoId, statsSnapshot: decision.stats, client,
      });
      if (credit.limitReached) return denied({ ...decision.stats, baseRemaining: 0 }, 'LIMIT_REACHED');
      if (!credit.success) throw dependencyUnavailable('image-credit-record');
      remaining = credit.remaining ?? Math.max(0, decision.stats.baseRemaining - 1);
    }

    return NextResponse.json({
      imageUrl, modelUsed, aspectRatio, imageSize, style, remaining, limit: decision?.stats.baseLimit ?? free,
    });
  } catch (error) {
    rethrowUnavailable(error);
    console.error('Image generation failed:', errorMessage(error));
    return apiError(500, 'Failed to generate image');
  }
}

export const POST = withSecurity(handler, {
  ...SECURITY_PRESETS.PUBLIC,
  paidWork: true,
  maxBodySize: 3 * 1024 * 1024, // transcripts can be large
});
