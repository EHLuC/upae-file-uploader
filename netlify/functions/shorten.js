/**
 * Função Netlify: Encurtador de Links
 * 
 * O que ela faz:
 * Pegauma URL longa do Cloudinary e cria um link curto e amigável.
 * Por exemplo: https://res.cloudinary.com/.../muito/longo/arquivo.jpg
 * Vira: https://upae.com.br/s/coxinha-feliz
 * 
 * Como funciona:
 * 1. Valido se a URL é realmente do Cloudinary (segurança)
 * 2. Gero um slug aleatório mas amigável (ex: "coxinha-feliz")
 * 3. Checo se esse slug já existe no banco de dados
 * 4. Se existir, tento outro slug (até 10 vezes)
 * 5. Guardo no banco de dados: slug → URL longa
 * 6. Pronto! Agora o link curto funciona
 * 
 * Segurança:
 * - Validação rigorosa de URL de entrada
 * - Não aceito URLs que apontam para outro lugar
 * - Rate limiting para evitar que alguém crie millions de links
 */

const crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');
const { validateRequest, getCorsHeaders, handleError, validateUrl } = require('./lib/security');

// Validar variáveis de ambiente (aceita SUPABASE_KEY ou SUPABASE_ANON_KEY como fallback)
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_KEY || process.env.SUPABASE_ANON_KEY;

if (!supabaseUrl) {
  throw new Error('Missing required environment variable: SUPABASE_URL');
}

if (!supabaseKey) {
  throw new Error('Missing required environment variable: SUPABASE_KEY');
}

const SUPABASE_TIMEOUT_MS = 8000;
const MAX_SLUG_ATTEMPTS = 8;
const MAX_TRANSIENT_RETRIES = 3;
const BASE_RETRY_DELAY_MS = 150;
const MAX_RETRY_DELAY_MS = 1200;
const SLUG_SUFFIX_LENGTH = 4;
const SLUG_SUFFIX_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';

const fetchWithTimeout = async (url, options = {}) => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), SUPABASE_TIMEOUT_MS);

  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal
    });
  } finally {
    clearTimeout(timeoutId);
  }
};

const supabase = createClient(supabaseUrl, supabaseKey, {
  global: {
    fetch: fetchWithTimeout
  }
});

// Listas de palavras para gerar slugs amigáveis (combinadas com sufixo curto aleatório)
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

const getBackoffDelay = (attempt) => {
  const exponential = Math.min(BASE_RETRY_DELAY_MS * Math.pow(2, attempt), MAX_RETRY_DELAY_MS);
  const jitter = crypto.randomInt(0, 100);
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
    'PGRST000',
    'PGRST001',
    'PGRST002',
    'PGRST003',
    '08000',
    '08003',
    '08006',
    '53300',
    '57P01',
    '57P03',
    'ABORT_ERR',
    'ECONNRESET',
    'ECONNREFUSED',
    'ETIMEDOUT',
    'ENOTFOUND',
    'UND_ERR_CONNECT_TIMEOUT',
    'UND_ERR_HEADERS_TIMEOUT'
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

const generateRandomSuffix = (length = SLUG_SUFFIX_LENGTH) => {
  let suffix = '';
  for (let i = 0; i < length; i++) {
    suffix += SLUG_SUFFIX_CHARS[crypto.randomInt(0, SLUG_SUFFIX_CHARS.length)];
  }
  return suffix;
};

const buildCandidateSlug = () => {
  const adjetivoAleatorio = adjetivos[crypto.randomInt(0, adjetivos.length)];
  const comidaAleatoria = comidas[crypto.randomInt(0, comidas.length)];
  const suffix = generateRandomSuffix();
  return `${comidaAleatoria}-${adjetivoAleatorio}-${suffix}`;
};

/**
 * Gera um slug único validado no banco.
 * Separa colisão real de erros transitórios/indisponibilidade do Supabase.
 * @returns {Promise<string>} Slug gerado
 */
const generateUniqueSlug = async () => {
  let transientFailures = 0;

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
        transientFailures++;
        if (transientFailures <= MAX_TRANSIENT_RETRIES) {
          await sleep(getBackoffDelay(transientFailures - 1));
          attempt--; // Não consome tentativa de colisão por falha transitória
          continue;
        }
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

    // Colisão real detectada: aguarda backoff curto antes de sortear outro slug
    if (attempt < MAX_SLUG_ATTEMPTS - 1) {
      await sleep(getBackoffDelay(attempt));
    }
  }

  throw createHttpError('Failed to generate unique slug after maximum attempts', 500);
};

/**
 * Salva o link encurtado no banco tratando race condition (23505) e falhas transitórias.
 * @param {string} longUrl - URL longa validada
 * @returns {Promise<string>} Slug persistido
 */
const createAndSaveShortenedLink = async (longUrl) => {
  let transientFailures = 0;

  for (let attempt = 0; attempt < MAX_SLUG_ATTEMPTS; attempt++) {
    const slug = await generateUniqueSlug();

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

    // Colisão real na escrita (race condition com UNIQUE constraint)
    if (isUniqueViolation(insertError)) {
      if (attempt < MAX_SLUG_ATTEMPTS - 1) {
        await sleep(getBackoffDelay(attempt));
        continue;
      }
      throw createHttpError('Failed to generate unique slug after maximum attempts', 500, insertError);
    }

    // Erro transitório (rede, timeout, cold start, 5xx)
    if (isTransientSupabaseError(insertError)) {
      transientFailures++;
      if (transientFailures <= MAX_TRANSIENT_RETRIES) {
        await sleep(getBackoffDelay(transientFailures - 1));
        attempt--; // Não consome tentativa de colisão por falha transitória
        continue;
      }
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

exports.handler = async (event) => {
  try {
    // Validações iniciais
    const validationError = validateRequest(event, { validateBody: true });
    if (validationError) {
      return validationError;
    }

    // Apenas POST permitido
    if (event.httpMethod !== 'POST' && event.httpMethod !== 'OPTIONS') {
      return {
        statusCode: 405,
        headers: getCorsHeaders(),
        body: JSON.stringify({ error: 'Method not allowed' })
      };
    }

    // Responder a CORS preflight
    if (event.httpMethod === 'OPTIONS') {
      return {
        statusCode: 200,
        headers: getCorsHeaders(),
        body: ''
      };
    }

    // Extrair e validar body
    let requestBody;
    try {
      requestBody = JSON.parse(event.body);
    } catch {
      return {
        statusCode: 400,
        headers: getCorsHeaders(),
        body: JSON.stringify({ error: 'Invalid JSON body' })
      };
    }

    const { longUrl } = requestBody;

    // Validação rigorosa da URL
    if (!longUrl || typeof longUrl !== 'string') {
      return {
        statusCode: 400,
        headers: getCorsHeaders(),
        body: JSON.stringify({ error: 'URL longa não fornecida ou é inválida' })
      };
    }

    if (!validateUrl(longUrl)) {
      return {
        statusCode: 400,
        headers: getCorsHeaders(),
        body: JSON.stringify({ error: 'URL inválida ou não permitida' })
      };
    }

    // Gera slug único e persiste no banco com tratamento de colisão e falhas transitórias
    const slug = await createAndSaveShortenedLink(longUrl);

    return {
      statusCode: 200,
      headers: getCorsHeaders(),
      body: JSON.stringify({ slug: slug })
    };

  } catch (error) {
    return handleError(error, 500);
  }
};