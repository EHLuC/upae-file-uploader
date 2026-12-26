/**
 * Test Suite - Validação de Segurança e Funcionalidade
 * Executa testes da camada de segurança (backend)
 */

// Importar módulo de segurança
const security = require('./netlify/functions/lib/security');

// Cores para output no terminal
const colors = {
  reset: '\x1b[0m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  blue: '\x1b[36m'
};

let totalTests = 0;
let passedTests = 0;
let failedTests = 0;

/**
 * Testa uma asserção
 */
const assert = (condition, message) => {
  totalTests++;
  if (condition) {
    passedTests++;
    console.log(`${colors.green}✓${colors.reset} ${message}`);
  } else {
    failedTests++;
    console.log(`${colors.red}✗${colors.reset} ${message}`);
  }
};

/**
 * Agrupa testes por categoria
 */
const describe = (category, tests) => {
  console.log(`\n${colors.blue}${category}${colors.reset}`);
  tests();
};

// ============ TESTES DE VALIDAÇÃO ============

describe('Validação de Input', () => {
  // Teste 1: Input válido
  assert(
    security.validateInput('valid-slug-123', { maxLength: 50 }),
    'Aceita slug válido'
  );

  // Teste 2: Input muito longo
  assert(
    !security.validateInput('a'.repeat(501), { maxLength: 500 }),
    'Rejeita input muito longo'
  );

  // Teste 3: Input vazio
  assert(
    !security.validateInput('', { allowEmpty: false }),
    'Rejeita input vazio quando não permitido'
  );

  // Teste 4: Input vazio permitido
  assert(
    security.validateInput('', { allowEmpty: true }),
    'Aceita input vazio quando permitido'
  );

  // Teste 5: Input com caracteres inválidos
  assert(
    !security.validateInput('invalid<script>', { pattern: /^[\w\-]+$/ }),
    'Rejeita caracteres perigosos'
  );
});

// ============ TESTES DE SANITIZAÇÃO ============

describe('Sanitização de String', () => {
  // Teste 1: Remove tags XSS
  const sanitized1 = security.sanitizeString('<script>alert("xss")</script>');
  assert(
    !sanitized1.includes('<') && !sanitized1.includes('>'),
    'Remove tags < e >'
  );

  // Teste 2: Remove quoted
  const sanitized2 = security.sanitizeString('test"string\'with`quotes');
  assert(
    !sanitized2.includes('"') && !sanitized2.includes("'") && !sanitized2.includes('`'),
    'Remove tags de quote'
  );

  // Teste 3: Trim de espaços
  const sanitized3 = security.sanitizeString('  hello  ');
  assert(
    sanitized3 === 'hello',
    'Remove espaços em branco'
  );

  // Teste 4: Limite de comprimento
  const sanitized4 = security.sanitizeString('a'.repeat(200));
    assert(
    sanitized4.length === 100,
    'Limita string em 100 caracteres'
  );
});

// ============ TESTES DE VALIDAÇÃO DE SLUG ============

describe('Validação de Slug', () => {
  // Teste 1: Slug válido
  assert(
    security.validateSlug('coxinha-feliz'),
    'Aceita slug válido com hífen'
  );

  // Teste 2: Slug muito longo
  assert(
    !security.validateSlug('a'.repeat(51)),
    'Rejeita slug com mais de 50 caracteres'
  );

  // Teste 3: Slug vazio
  assert(
    !security.validateSlug(''),
    'Rejeita slug vazio'
  );

  // Teste 4: Slug com caracteres inválidos
  assert(
    !security.validateSlug('invalid_slug'),
    'Rejeita underscore'
  );

  // Teste 5: Slug com números
  assert(
    security.validateSlug('slug-123'),
    'Aceita números'
  );
});

// ============ TESTES DE VALIDAÇÃO DE URL ============

describe('Validação de URL', () => {
  // Teste 1: URL válida HTTPS
  assert(
    security.validateUrl('https://res.cloudinary.com/test/image.jpg'),
    'Aceita URL HTTPS válida do Cloudinary'
  );

  // Teste 2: URL HTTP (insegura)
  assert(
    !security.validateUrl('http://res.cloudinary.com/test/image.jpg'),
    'Rejeita URL HTTP'
  );

  // Teste 3: URL de domínio não permitido
  assert(
    !security.validateUrl('https://exemplo.com/arquivo'),
    'Rejeita domínio não autorizado'
  );

  // Teste 4: String inválida como URL
  assert(
    !security.validateUrl('not a url'),
    'Rejeita string inválida'
  );

  // Teste 5: URL com Supabase (não autorizado)
  assert(
    !security.validateUrl('https://supabase.com/api'),
    'Rejeita URLs de terceiros não autorizadas'
  );
});

// ============ TESTES DE RATE LIMITING ============

describe('Rate Limiting', () => {
  // Reset para teste
  for (let i = 0; i < 35; i++) {
    security.checkRateLimit('test-ip-1');
  }

  // Teste 1: Rate limit ativado após limite
  const limitExceeded = !security.checkRateLimit('test-ip-1');
  assert(
    limitExceeded,
    'Bloqueia requisições após limiar'
  );

  // Teste 2: IP diferente não é afetado
  assert(
    security.checkRateLimit('test-ip-2'),
    'Limita por IP (não afeta outros IPs)'
  );
});

// ============ TESTES DE CORS HEADERS ============

describe('CORS Headers', () => {
  const headers = security.getCorsHeaders();

  // Teste 1: Headers básicos presentes
  assert(
    headers['Access-Control-Allow-Origin'] !== undefined,
    'CORS origin header presente'
  );

  // Teste 2: Headers de método presentes
  assert(
    headers['Access-Control-Allow-Methods'] !== undefined,
    'CORS methods header presente'
  );

  // Teste 3: Content-Type configurado
  assert(
    headers['Content-Type'] === 'application/json',
    'Content-Type é JSON'
  );

  // Teste 4: Origin é HTTPS
  assert(
    headers['Access-Control-Allow-Origin'].includes('https'),
    'Origin configurado como HTTPS'
  );
});

// ============ TESTES DE ERROR HANDLING ============

describe('Error Handling', () => {
  // Teste 1: Error response com status correto
  const error = new Error('Test error');
  const response = security.handleError(error, 400);
  assert(
    response.statusCode === 400,
    'Retorna status code correto'
  );

  // Teste 2: Response tem estrutura correta
  assert(
    response.headers && response.body,
    'Response tem headers e body'
  );

  // Teste 3: Body é JSON válido
  try {
    const parsed = JSON.parse(response.body);
    assert(
      parsed.error !== undefined,
      'Body possui campo error'
    );
  } catch {
    assert(false, 'Body não é JSON válido');
  }
});

// ============ TESTES DE AUSÊNCIA DE RASTREADORES ============

const fs = require('fs');
const configHandler = require('./netlify/functions/config').handler;

describe('Configuração e Privacidade', () => {
  const html = fs.readFileSync('./index.html', 'utf8');
  assert(
    !/posthog|googletagmanager|google-analytics|gtag\(/i.test(html),
    'index.html não contém PostHog nem Google Analytics'
  );
  assert(
    !/cloud\.umami\.is|gateway\.umami\.is/i.test(html),
    'index.html não referencia URL externa direta do Umami'
  );
  assert(
    html.includes('src="/u/script.js"') && html.includes('data-do-not-track="true"'),
    'index.html carrega Umami via proxy de mesma origem com Do Not Track ativo'
  );

  const headersFile = fs.readFileSync('./_headers', 'utf8');
  assert(
    headersFile.includes("script-src 'self'") &&
      headersFile.includes("connect-src 'self'") &&
      !/umami\.is|posthog|google-analytics|googletagmanager/i.test(headersFile),
    'CSP permite self em script-src e connect-src sem domínios de analytics de terceiros'
  );

  const clientScript = fs.readFileSync('./script.js', 'utf8');
  const uiScript = fs.readFileSync('./js/ui-manager.js', 'utf8');
  const configScript = fs.readFileSync('./config.js', 'utf8');
  assert(
    !/posthog|gtag\(/i.test(clientScript + uiScript + configScript),
    'Scripts do frontend não contêm referências a PostHog ou GA4'
  );
});

const runAsyncTests = async () => {
  describe('Config Endpoint', () => {});
  const previousCloudName = process.env.CLOUDINARY_CLOUD_NAME;
  process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
  try {
    const res = await configHandler();
    const body = JSON.parse(res.body);
    assert(res.statusCode === 200, 'Config endpoint retorna 200');
    assert(body.cloudName === 'test-cloud', 'Config endpoint retorna cloudName');
    assert(!('posthogKey' in body), 'Config endpoint não retorna posthogKey');
  } finally {
    if (previousCloudName === undefined) {
      delete process.env.CLOUDINARY_CLOUD_NAME;
    } else {
      process.env.CLOUDINARY_CLOUD_NAME = previousCloudName;
    }
  }

  describe('Umami Worker Proxy', () => {});
  const workerModule = await import('./cloudflare/worker.mjs');
  const worker = workerModule.default;
  const originalFetch = global.fetch;

  try {
    let capturedCalls = [];
    global.fetch = async (url, options = {}) => {
      capturedCalls.push({ url, options });
      if (url === 'https://cloud.umami.is/script.js') {
        return new Response('/* umami-script */', { status: 200 });
      }
      if (url === 'https://gateway.umami.is/api/send') {
        return new Response(JSON.stringify({ cache: 'tok' }), { status: 200 });
      }
      return new Response('unexpected', { status: 500 });
    };

    // Teste 1: GET /u/script.js
    const scriptRes = await worker.fetch(
      new Request('https://upae.com.br/u/script.js', {
        method: 'GET',
        headers: { Cookie: 'session=should-not-leak' }
      }),
      {}
    );
    assert(scriptRes.status === 200, 'GET /u/script.js retorna 200');
    assert(
      scriptRes.headers.get('Content-Type') === 'application/javascript; charset=utf-8',
      'GET /u/script.js retorna Content-Type application/javascript'
    );
    assert(
      scriptRes.headers.get('Cache-Control') === 'public, max-age=3600',
      'GET /u/script.js define Cache-Control public, max-age=3600'
    );
    assert(
      capturedCalls[0]?.url === 'https://cloud.umami.is/script.js' &&
        !capturedCalls[0]?.options?.headers?.Cookie &&
        !capturedCalls[0]?.options?.headers?.cookie,
      'GET /u/script.js busca cloud.umami.is sem encaminhar Cookie'
    );

    // Teste 2: POST /api/send
    capturedCalls = [];
    const sendRes = await worker.fetch(
      new Request('https://upae.com.br/api/send', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'Mozilla/5.0 Test',
          'Accept-Language': 'pt-BR',
          'x-umami-website-id': '1aa19027-cbd9-49a7-8295-5c6445a2736b',
          'x-umami-hostname': 'upae.com.br',
          Cookie: 'user_cookie=secret'
        },
        body: JSON.stringify({ type: 'event', payload: { website: '1aa19027-cbd9-49a7-8295-5c6445a2736b' } })
      }),
      {}
    );
    assert(sendRes.status === 200, 'POST /api/send retorna 200');
    const sendCall = capturedCalls[0];
    assert(
      sendCall?.url === 'https://gateway.umami.is/api/send',
      'POST /api/send encaminha para https://gateway.umami.is/api/send'
    );
    assert(
      sendCall?.options?.headers?.['user-agent'] === 'Mozilla/5.0 Test' &&
        sendCall?.options?.headers?.['accept-language'] === 'pt-BR' &&
        sendCall?.options?.headers?.['x-umami-website-id'] === '1aa19027-cbd9-49a7-8295-5c6445a2736b',
      'POST /api/send preserva headers necessários do Umami'
    );
    assert(
      !sendCall?.options?.headers?.Cookie && !sendCall?.options?.headers?.cookie,
      'POST /api/send não encaminha Cookie do usuário'
    );

    // Teste 3: Falha de rede no upstream não derruba o Worker
    global.fetch = async () => {
      throw new Error('upstream network failure');
    };
    const fallbackRes = await worker.fetch(
      new Request('https://upae.com.br/api/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'event', payload: {} })
      }),
      {}
    );
    assert(
      fallbackRes.status === 202,
      'POST /api/send captura falha de rede do upstream sem quebrar o Worker'
    );

    // ============ TESTES DE HEARTBEAT RPC (SCHEDULED) ============
    describe('Supabase Heartbeat RPC', () => {});
    capturedCalls = [];
    global.fetch = async (url, options = {}) => {
      capturedCalls.push({ url, options });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    let waitedPromise = null;
    worker.scheduled(
      { cron: '0 12 */3 * *' },
      { SUPABASE_URL: 'https://mock.supabase.co/', SUPABASE_ANON_KEY: 'mock-anon-key' },
      { waitUntil: (promise) => { waitedPromise = promise; } }
    );
    assert(Boolean(waitedPromise), 'scheduled() registra promise via ctx.waitUntil');
    await waitedPromise;

    const hbCall = capturedCalls[0];
    assert(
      hbCall?.url === 'https://mock.supabase.co/rest/v1/rpc/heartbeat' &&
        !hbCall?.url.includes('/rest/v1/links'),
      'scheduled() chama POST /rest/v1/rpc/heartbeat sem consultar /rest/v1/links'
    );
    assert(
      hbCall?.options?.method === 'POST' &&
        hbCall?.options?.body === '{}' &&
        hbCall?.options?.headers?.apikey === 'mock-anon-key' &&
        hbCall?.options?.headers?.Authorization === 'Bearer mock-anon-key' &&
        hbCall?.options?.headers?.['Content-Type'] === 'application/json',
      'scheduled() envia método POST, body {} e headers corretos'
    );

    // ============ TESTES DE RATE LIMITING NO WORKER ============
    describe('Worker Rate Limiting', () => {});
    const mockEnv = {
      CLOUDINARY_CLOUD_NAME: 'demo-cloud',
      CLOUDINARY_API_KEY: '123456',
      CLOUDINARY_API_SECRET: 'mock-secret'
    };

    let lastStatus = 0;
    for (let i = 0; i < 15; i++) {
      const res = await worker.fetch(
        new Request('https://upae.com.br/.netlify/functions/generate-signature', {
          method: 'GET',
          headers: { 'CF-Connecting-IP': '198.51.100.10' }
        }),
        mockEnv
      );
      lastStatus = res.status;
    }
    assert(lastStatus === 200, 'Permite até 15 requisições por minuto em generate-signature');

    const blockedRes = await worker.fetch(
      new Request('https://upae.com.br/.netlify/functions/generate-signature', {
        method: 'GET',
        headers: { 'CF-Connecting-IP': '198.51.100.10' }
      }),
      mockEnv
    );
    assert(
      blockedRes.status === 429 && Number(blockedRes.headers.get('Retry-After')) >= 1,
      'Bloqueia com 429 e Retry-After ao exceder limite por IP em rota de upload'
    );

    const otherIpRes = await worker.fetch(
      new Request('https://upae.com.br/.netlify/functions/generate-signature', {
        method: 'GET',
        headers: { 'CF-Connecting-IP': '198.51.100.11' }
      }),
      mockEnv
    );
    assert(otherIpRes.status === 200, 'Outro IP continua operando normalmente (200)');

    // ============ TESTES DE SANITIZAÇÃO DE FILENAME ============
    describe('Sanitização de Nome de Arquivo', () => {});
    const FileValidator = require('./js/validation');

    assert(
      FileValidator.sanitizeFilename('Captura de tela (1).png') === 'Captura-de-tela-1.png',
      'Sanitiza espaços e parênteses preservando extensão'
    );
    assert(
      FileValidator.sanitizeFilename('Relatório Farmácia #02.pdf') === 'Relatorio-Farmacia-02.pdf',
      'Remove acentos e # preservando extensão'
    );
    assert(
      FileValidator.sanitizeFilename('../../evil.png') === 'evil.png',
      'Remove path traversal (../../evil.png -> evil.png)'
    );
    assert(
      FileValidator.sanitizeFilename('###.png') === '' &&
        FileValidator.sanitizeFilename('...') === '',
      'Retorna vazio para nomes sem caracteres válidos após sanitização'
    );

    const validatedFile = FileValidator.validate({
      name: 'Relatório Farmácia #02.pdf',
      type: 'application/pdf',
      size: 1024
    });
    assert(
      validatedFile.isValid && validatedFile.sanitizedName === 'Relatorio-Farmacia-02.pdf',
      'validateFile aceita arquivo com nome comum e retorna sanitizedName'
    );

    const invalidNameFile = FileValidator.validate({
      name: '###.png',
      type: 'image/png',
      size: 1024
    });
    assert(
      !invalidNameFile.isValid,
      'validateFile rejeita arquivo cujo nome fica vazio após sanitização'
    );
  } finally {
    global.fetch = originalFetch;
  }
};

// ============ RESUMO ============

runAsyncTests().then(() => {
  console.log(`\n${colors.blue}${'='.repeat(50)}${colors.reset}`);
  console.log(`${colors.blue}Resultado dos Testes${colors.reset}`);
  console.log(`${colors.blue}${'='.repeat(50)}${colors.reset}\n`);

  console.log(`Total: ${colors.yellow}${totalTests}${colors.reset}`);
  console.log(`Passou: ${colors.green}${passedTests}${colors.reset}`);
  console.log(`Falhou: ${colors.red}${failedTests}${colors.reset}\n`);

  if (failedTests === 0) {
    console.log(`${colors.green}✅ Todos os testes passaram!${colors.reset}\n`);
    process.exit(0);
  } else {
    console.log(`${colors.red}❌ ${failedTests} teste(s) falharam!${colors.reset}\n`);
    process.exit(1);
  }
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
