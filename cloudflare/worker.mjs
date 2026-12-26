/**
 * Cloudflare Worker entrypoint for Upae.
 * Preserves existing routes (/.netlify/functions/* and /s/:slug) and static asset serving.
 */

import { createClient } from '@supabase/supabase-js';
import security from '../netlify/functions/lib/security.js';

const {
  validateRequest,
  getCorsHeaders,
  handleError,
  validateUrl,
  validateSlug
} = security;

const SUPABASE_TIMEOUT_MS = 8000;
const UMAMI_PROXY_TIMEOUT_MS = 5000;
const UMAMI_SCRIPT_URL = 'https://cloud.umami.is/script.js';
const UMAMI_COLLECT_URL = 'https://gateway.umami.is/api/send';
const UMAMI_MAX_PAYLOAD_BYTES = 16384;
const MAX_SLUG_ATTEMPTS = 8;

// Rate limiting em memória por isolate (camada gratuita inicial).
// Pode ser evoluído futuramente para Cloudflare Rate Limiting Rules / WAF.
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_ENTRIES = 5000;
const RATE_LIMITS = {
  upload: 15,
  analytics: 60
};
const rateLimitStore = new Map();
const BASE_RETRY_DELAY_MS = 150;
const MAX_RETRY_DELAY_MS = 1200;
const SLUG_SUFFIX_LENGTH = 4;
const SLUG_SUFFIX_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
const SIGNATURE_EXPIRY = 300;

const adjetivos = [
  'rapido', 'feliz', 'agil', 'dourado', 'espacial', 'secreto', 'veloz',
  'lendario', 'magico', 'brilhante', 'forte', 'astuto', 'valente', 'curioso',
  'sereno', 'vibrante', 'epico', 'lunar', 'solar', 'etereo', 'cosmico',
  'criativo', 'radiante', 'noturno', 'tropical', 'audaz', 'supremo', 'fresco'
];

const comidas = [
  'coxinha', 'pastel', 'picanha', 'brigadeiro', 'mandioca', 'laranja',
  'cupuacu', 'caju', 'tapioca', 'vatapa', 'acaraje', 'feijoada', 'caipirinha',
  'pudim', 'churrasco', 'pacoca', 'guarana', 'jabuticaba', 'maracuja', 'acai',
  'farofa', 'moqueca', 'pirao', 'carambola', 'pamonha', 'canjica', 'empada',
  'quindim', 'curau', 'beijinho', 'cuscuz', 'pipoca'
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const randomInt = (max) => {
  const limit = Math.floor(0x100000000 / max) * max;
  const buf = new Uint32Array(1);
  let value;
  do {
    crypto.getRandomValues(buf);
    value = buf[0];
  } while (value >= limit);
  return value % max;
};

const getBackoffDelay = (attempt) => {
  const exponential = Math.min(BASE_RETRY_DELAY_MS * Math.pow(2, attempt), MAX_RETRY_DELAY_MS);
  const jitter = randomInt(100);
  return exponential + jitter;
};

const createHttpError = (message, statusCode, cause) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  if (cause?.code) {
    error.code = cause.code;
  }
  return error;
};

const isUniqueViolation = (error) => error?.code === '23505';

const isTransientSupabaseError = (error) => {
  if (!error) return false;

  const status = Number(error.status ?? error.statusCode);
  if (status >= 500 || status === 408 || status === 429) {
    return true;
  }

  const transientCodes = new Set([
    'PGRST000', 'PGRST001', 'PGRST002', 'PGRST003',
    '08000', '08003', '08006', '53300', '57P01', '57P03',
    'ABORT_ERR', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT',
    'ENOTFOUND', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT'
  ]);

  if (error.code && transientCodes.has(String(error.code))) {
    return true;
  }

  if (error.name === 'AbortError' || error.name === 'FetchError') {
    return true;
  }

  const message = `${error.message || ''} ${error.details || ''}`.toLowerCase();
  return (
    message.includes('fetch failed') ||
    message.includes('timeout') ||
    message.includes('timed out') ||
    message.includes('aborted') ||
    message.includes('network') ||
    message.includes('socket') ||
    message.includes('econnreset') ||
    message.includes('service unavailable') ||
    message.includes('bad gateway') ||
    message.includes('gateway timeout')
  );
};

const fetchWithTimeout = async (url, options = {}, timeoutMs = SUPABASE_TIMEOUT_MS) => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal
    });
  } finally {
    clearTimeout(timeoutId);
  }
};

const createSupabaseClient = (env) => {
  const supabaseUrl = env.SUPABASE_URL;
  const supabaseKey = env.SUPABASE_KEY || env.SUPABASE_ANON_KEY;

  if (!supabaseUrl) {
    throw new Error('Missing required environment variable: SUPABASE_URL');
  }

  if (!supabaseKey) {
    throw new Error('Missing required environment variable: SUPABASE_KEY');
  }

  return createClient(supabaseUrl, supabaseKey, {
    global: {
      fetch: fetchWithTimeout
    }
  });
};

const buildCandidateSlug = () => {
  const adjetivo = adjetivos[randomInt(adjetivos.length)];
  const comida = comidas[randomInt(comidas.length)];
  let suffix = '';
  for (let i = 0; i < SLUG_SUFFIX_LENGTH; i++) {
    suffix += SLUG_SUFFIX_CHARS[randomInt(SLUG_SUFFIX_CHARS.length)];
  }
  return `${comida}-${adjetivo}-${suffix}`;
};

const generateUniqueSlug = async (supabase) => {
  for (let attempt = 0; attempt < MAX_SLUG_ATTEMPTS; attempt++) {
    const slug = buildCandidateSlug();

    let data;
    let error;
    try {
      const response = await supabase
        .from('links')
        .select('slug')
        .eq('slug', slug)
        .maybeSingle();

      data = response.data;
      error = response.error;
    } catch (unexpectedError) {
      error = unexpectedError;
    }

    if (error && error.code !== 'PGRST116') {
      console.error('Supabase slug check error:', {
        attempt,
        code: error.code,
        status: error.status ?? error.statusCode,
        message: error.message
      });

      if (isTransientSupabaseError(error)) {
        throw createHttpError(
          'Serviço de banco de dados temporariamente indisponível. Tente novamente.',
          503,
          error
        );
      }

      throw createHttpError('Failed to check slug availability', 500, error);
    }

    if (!data) {
      return slug;
    }

    if (attempt < MAX_SLUG_ATTEMPTS - 1) {
      await sleep(getBackoffDelay(attempt));
    }
  }

  throw createHttpError('Failed to generate unique slug after maximum attempts', 500);
};

const createAndSaveShortenedLink = async (supabase, longUrl) => {
  for (let attempt = 0; attempt < MAX_SLUG_ATTEMPTS; attempt++) {
    const slug = await generateUniqueSlug(supabase);

    if (!slug || slug.length < 3 || slug.length > 50) {
      throw createHttpError('Generated slug does not meet requirements', 500);
    }

    let insertError;
    try {
      const response = await supabase
        .from('links')
        .insert({
          slug: slug,
          original_url: longUrl,
          created_at: new Date().toISOString()
        });

      insertError = response.error;
    } catch (unexpectedError) {
      insertError = unexpectedError;
    }

    if (!insertError) {
      return slug;
    }

    console.error('Insert error details:', {
      attempt,
      code: insertError.code,
      status: insertError.status ?? insertError.statusCode,
      message: insertError.message,
      details: insertError.details,
      hint: insertError.hint
    });

    if (isUniqueViolation(insertError)) {
      if (attempt < MAX_SLUG_ATTEMPTS - 1) {
        await sleep(getBackoffDelay(attempt));
        continue;
      }
      throw createHttpError('Failed to generate unique slug after maximum attempts', 500, insertError);
    }

    if (isTransientSupabaseError(insertError)) {
      throw createHttpError(
        'Serviço de banco de dados temporariamente indisponível. Tente novamente.',
        503,
        insertError
      );
    }

    throw createHttpError('Failed to save shortened link', 500, insertError);
  }

  throw createHttpError('Failed to generate unique slug after maximum attempts', 500);
};

export const signCloudinaryParams = async (params, apiSecret) => {
  const sortedQuery = Object.keys(params)
    .filter((key) => params[key] !== undefined && params[key] !== null && params[key] !== '')
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join('&');

  const data = new TextEncoder().encode(`${sortedQuery}${apiSecret}`);
  const hashBuffer = await crypto.subtle.digest('SHA-1', data);
  return Array.from(new Uint8Array(hashBuffer))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
};

const toSecurityEvent = async (request, url, includeBody) => {
  const headers = {};
  request.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });

  const queryStringParameters = {};
  url.searchParams.forEach((value, key) => {
    queryStringParameters[key] = value;
  });

  return {
    httpMethod: request.method,
    path: url.pathname,
    headers,
    queryStringParameters,
    body: includeBody && request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'OPTIONS'
      ? await request.text()
      : null
  };
};

const toWorkerResponse = (netlifyResponse) => {
  return new Response(netlifyResponse.body ?? '', {
    status: netlifyResponse.statusCode,
    headers: netlifyResponse.headers || {}
  });
};

const syncRuntimeEnv = (env) => {
  if (typeof process !== 'undefined' && process.env && env.ALLOWED_ORIGIN) {
    process.env['ALLOWED_ORIGIN'] = env.ALLOWED_ORIGIN;
  }
};

const handleConfig = (env) => {
  return new Response(
    JSON.stringify({
      cloudName: env.CLOUDINARY_CLOUD_NAME || ''
    }),
    {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=3600',
        'Access-Control-Allow-Origin': '*'
      }
    }
  );
};

const handleGenerateSignature = async (request, url, env) => {
  try {
    const event = await toSecurityEvent(request, url, false);
    const validationError = validateRequest(event, { validateBody: false });
    if (validationError) {
      return toWorkerResponse(validationError);
    }

    if (!['GET', 'OPTIONS'].includes(event.httpMethod)) {
      return toWorkerResponse({
        statusCode: 405,
        headers: getCorsHeaders(),
        body: JSON.stringify({ error: 'Method not allowed' })
      });
    }

    if (event.httpMethod === 'OPTIONS') {
      return toWorkerResponse({
        statusCode: 200,
        headers: getCorsHeaders(),
        body: ''
      });
    }

    const cloudName = env.CLOUDINARY_CLOUD_NAME;
    const apiKey = env.CLOUDINARY_API_KEY;
    const apiSecret = env.CLOUDINARY_API_SECRET;

    if (!cloudName || !apiKey || !apiSecret) {
      throw new Error('Missing required Cloudinary environment variables');
    }

    const timestamp = Math.round(Date.now() / 1000);
    const signaturePayload = {
      timestamp,
      use_filename: 'true',
      unique_filename: 'false'
    };

    const signature = await signCloudinaryParams(signaturePayload, apiSecret);

    return toWorkerResponse({
      statusCode: 200,
      headers: getCorsHeaders(),
      body: JSON.stringify({
        signature,
        timestamp,
        api_key: apiKey,
        expiry: timestamp + SIGNATURE_EXPIRY,
        cloud_name: cloudName
      })
    });
  } catch (error) {
    return toWorkerResponse(handleError(error, 500));
  }
};

const handleShorten = async (request, url, env) => {
  try {
    const event = await toSecurityEvent(request, url, true);
    const validationError = validateRequest(event, { validateBody: true });
    if (validationError) {
      return toWorkerResponse(validationError);
    }

    if (event.httpMethod !== 'POST' && event.httpMethod !== 'OPTIONS') {
      return toWorkerResponse({
        statusCode: 405,
        headers: getCorsHeaders(),
        body: JSON.stringify({ error: 'Method not allowed' })
      });
    }

    if (event.httpMethod === 'OPTIONS') {
      return toWorkerResponse({
        statusCode: 200,
        headers: getCorsHeaders(),
        body: ''
      });
    }

    let requestBody;
    try {
      requestBody = JSON.parse(event.body);
    } catch {
      return toWorkerResponse({
        statusCode: 400,
        headers: getCorsHeaders(),
        body: JSON.stringify({ error: 'Invalid JSON body' })
      });
    }

    const { longUrl } = requestBody;

    if (!longUrl || typeof longUrl !== 'string') {
      return toWorkerResponse({
        statusCode: 400,
        headers: getCorsHeaders(),
        body: JSON.stringify({ error: 'URL longa não fornecida ou é inválida' })
      });
    }

    if (!validateUrl(longUrl)) {
      return toWorkerResponse({
        statusCode: 400,
        headers: getCorsHeaders(),
        body: JSON.stringify({ error: 'URL inválida ou não permitida' })
      });
    }

    const supabase = createSupabaseClient(env);
    const slug = await createAndSaveShortenedLink(supabase, longUrl);

    return toWorkerResponse({
      statusCode: 200,
      headers: getCorsHeaders(),
      body: JSON.stringify({ slug })
    });
  } catch (error) {
    return toWorkerResponse(handleError(error, 500));
  }
};

const handleRedirect = async (request, url, env) => {
  try {
    const event = await toSecurityEvent(request, url, false);
    const validationError = validateRequest(event, { validateBody: false });
    if (validationError) {
      return toWorkerResponse(validationError);
    }

    if (!['GET', 'OPTIONS'].includes(event.httpMethod)) {
      return toWorkerResponse({
        statusCode: 405,
        headers: getCorsHeaders(),
        body: JSON.stringify({ error: 'Method not allowed' })
      });
    }

    if (event.httpMethod === 'OPTIONS') {
      return toWorkerResponse({
        statusCode: 200,
        headers: getCorsHeaders(),
        body: ''
      });
    }

    let slug = null;
    const pathParts = event.path.split('/');
    const slugIndex = pathParts.indexOf('s');
    if (slugIndex !== -1 && pathParts[slugIndex + 1]) {
      slug = pathParts[slugIndex + 1].split('?')[0];
    }

    if (!slug && event.queryStringParameters?.slug) {
      slug = event.queryStringParameters.slug;
    }

    if (!slug || !validateSlug(slug)) {
      return toWorkerResponse({
        statusCode: 302,
        headers: {
          Location: '/',
          ...getCorsHeaders()
        },
        body: ''
      });
    }

    const supabase = createSupabaseClient(env);
    const { data, error } = await supabase
      .from('links')
      .select('original_url')
      .eq('slug', slug)
      .single();

    if (error || !data) {
      console.warn(`Link not found for slug: ${slug}`);
      return toWorkerResponse({
        statusCode: 404,
        headers: getCorsHeaders(),
        body: 'Ops! Este link não existe ou foi removido.'
      });
    }

    const urlRegex = /^https?:\/\/.+/i;
    if (!urlRegex.test(data.original_url)) {
      throw new Error(`Invalid URL format in database for slug: ${slug}`);
    }

    return toWorkerResponse({
      statusCode: 302,
      headers: {
        Location: data.original_url,
        ...getCorsHeaders(),
        'Cache-Control': 'no-cache'
      },
      body: ''
    });
  } catch (error) {
    return toWorkerResponse(handleError(error, 500));
  }
};

const handleUmamiScript = async (request) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405 });
  }

  try {
    const upstreamResponse = await fetchWithTimeout(
      UMAMI_SCRIPT_URL,
      {
        method: request.method,
        headers: {
          Accept: 'application/javascript, text/javascript, */*'
        }
      },
      UMAMI_PROXY_TIMEOUT_MS
    );

    if (!upstreamResponse.ok) {
      return new Response('', {
        status: 502,
        headers: {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-store'
        }
      });
    }

    const scriptBody = request.method === 'HEAD' ? null : await upstreamResponse.text();

    return new Response(scriptBody, {
      status: 200,
      headers: {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'public, max-age=3600',
        'X-Content-Type-Options': 'nosniff'
      }
    });
  } catch (error) {
    console.warn('Umami script proxy error:', error?.message || 'Unknown error');
    return new Response('', {
      status: 502,
      headers: {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-store'
      }
    });
  }
};

const handleUmamiSend = async (request) => {
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: getCorsHeaders()
    });
  }

  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: getCorsHeaders()
    });
  }

  try {
    const bodyText = await request.text();
    if (!bodyText || bodyText.length > UMAMI_MAX_PAYLOAD_BYTES) {
      return new Response(JSON.stringify({ error: 'Invalid analytics payload' }), {
        status: 400,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store'
        }
      });
    }

    // Encaminha apenas headers estritamente necessários; nunca envia Cookie nem IP do cliente
    const forwardedHeaders = {
      'Content-Type': 'application/json'
    };

    const allowedHeaderNames = [
      'user-agent',
      'accept-language',
      'x-umami-website-id',
      'x-umami-hostname',
      'x-umami-cache'
    ];

    for (const headerName of allowedHeaderNames) {
      const headerValue = request.headers.get(headerName);
      if (headerValue) {
        forwardedHeaders[headerName] = headerValue;
      }
    }

    const upstreamResponse = await fetchWithTimeout(
      UMAMI_COLLECT_URL,
      {
        method: 'POST',
        headers: forwardedHeaders,
        body: bodyText
      },
      UMAMI_PROXY_TIMEOUT_MS
    );

    const responseText = await upstreamResponse.text();

    return new Response(responseText, {
      status: upstreamResponse.status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store'
      }
    });
  } catch (error) {
    console.warn('Umami collect proxy error:', error?.message || 'Unknown error');
    return new Response(JSON.stringify({ ok: false }), {
      status: 202,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store'
      }
    });
  }
};

const getRequestIp = (request) => {
  return (
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown'
  );
};

const cleanupRateLimitStore = (now) => {
  if (rateLimitStore.size < RATE_LIMIT_MAX_ENTRIES) return;
  for (const [key, entry] of rateLimitStore.entries()) {
    if (entry.resetAt <= now) {
      rateLimitStore.delete(key);
    }
  }
  if (rateLimitStore.size >= RATE_LIMIT_MAX_ENTRIES) {
    rateLimitStore.clear();
  }
};

const checkWorkerRateLimit = (request, bucketName, maxRequests) => {
  if (request.method === 'OPTIONS') return null;

  const now = Date.now();
  cleanupRateLimitStore(now);

  const ip = getRequestIp(request);
  const key = `${bucketName}:${ip}`;
  let entry = rateLimitStore.get(key);

  if (!entry || entry.resetAt <= now) {
    entry = { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS };
    rateLimitStore.set(key, entry);
    return null;
  }

  entry.count += 1;

  if (entry.count > maxRequests) {
    const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    return new Response(
      JSON.stringify({ error: 'Muitas requisições. Tente novamente em instantes.' }),
      {
        status: 429,
        headers: {
          ...getCorsHeaders(),
          'Retry-After': String(retryAfter)
        }
      }
    );
  }

  return null;
};

const keepSupabaseAlive = async (env) => {
  const supabaseUrl = env.SUPABASE_URL;
  const supabaseKey = env.SUPABASE_KEY || env.SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseKey) {
    console.error('Supabase keep-alive skipped: missing SUPABASE_URL or SUPABASE_KEY');
    return;
  }

  const endpoint = `${supabaseUrl.replace(/\/+$/, '')}/rest/v1/rpc/heartbeat`;

  try {
    const response = await fetchWithTimeout(endpoint, {
      method: 'POST',
      headers: {
        apikey: supabaseKey,
        Authorization: `Bearer ${supabaseKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: '{}'
    });

    if (!response.ok) {
      console.error('Supabase keep-alive failed:', {
        status: response.status,
        statusText: response.statusText
      });
    }
  } catch (error) {
    console.error('Supabase keep-alive error:', {
      message: error?.message || 'Unknown error'
    });
  }
};

export default {
  async fetch(request, env) {
    syncRuntimeEnv(env);
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/u/script.js') {
      return handleUmamiScript(request);
    }

    if (path === '/api/send') {
      const limited = checkWorkerRateLimit(request, 'analytics', RATE_LIMITS.analytics);
      if (limited) return limited;
      return handleUmamiSend(request);
    }

    if (path === '/.netlify/functions/config' || path === '/api/config') {
      return handleConfig(env);
    }

    if (path === '/.netlify/functions/generate-signature' || path === '/api/generate-signature') {
      const limited = checkWorkerRateLimit(request, 'upload', RATE_LIMITS.upload);
      if (limited) return limited;
      return handleGenerateSignature(request, url, env);
    }

    if (path === '/.netlify/functions/shorten' || path === '/api/shorten') {
      const limited = checkWorkerRateLimit(request, 'upload', RATE_LIMITS.upload);
      if (limited) return limited;
      return handleShorten(request, url, env);
    }

    if (
      path === '/s' ||
      path.startsWith('/s/') ||
      path === '/.netlify/functions/redirect' ||
      path === '/api/redirect'
    ) {
      return handleRedirect(request, url, env);
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('Not Found', { status: 404 });
  },

  scheduled(event, env, ctx) {
    ctx.waitUntil(keepSupabaseAlive(env));
  }
};
