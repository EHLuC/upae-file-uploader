/**
 * Script Principal - Controlador de Upload
 * Refatorado com separação de responsabilidades e segurança
 * 
 * Dependências:
 * - js/validation.js (FileValidator)
 * - js/api-client.js (ApiClient)
 * - js/ui-manager.js (UIManager)
 */

/**
 * Principais mudanças na arquitetura:
 * 1. Separação clara entre validação, API e UI
 * 2. Tratamento de erro centralizado
 * 3. Retry automático com backoff exponencial
 * 4. Timeouts em requisições
 * 5. Logs estruturados para debugging
 * 6. Sem hardcoding de valores sensíveis
 */

/**
 * Captura eventos no PostHog de forma segura, sem quebrar o upload
 * quando o usuário utiliza bloqueador de anúncios ou proteção contra rastreamento.
 */
const safeCapture = (eventName, properties) => {
  try {
    if (typeof window.posthog?.capture === 'function') {
      window.posthog.capture(eventName, properties);
    }
  } catch (captureError) {
    console.warn('Analytics capture skipped:', captureError?.message || captureError);
  }
};

/**
 * Função principal de upload
 * Orquestra todo o fluxo: validação -> assinatura -> upload -> encurtador
 * Complexidade: O(1) operações sequenciais
 */
const handleUpload = async (file) => {
  try {
    // Espero o config carregar antes de fazer qualquer coisa
    // Isso garante que eu tenho o cloudName e posthogKey antes de usar
    await window.configLoaded;
    
    // --- VALIDAÇÃO ---
    const validation = FileValidator.validate(file);
    if (!validation.isValid) {
      UIManager.showStatus('Erro: ' + validation.error, 'error');
      return;
    }

    // Detectar o tipo de recurso ANTES do upload
    // Isso é crítico porque PDFs, ZIPs etc precisam ir como "raw" desde o início
    const imageTypes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/bmp', 'image/svg+xml'];
    const videoTypes = ['video/mp4', 'video/webm', 'video/quicktime', 'video/x-msvideo'];
    
    let resourceType = 'raw'; // Default para arquivos genéricos
    if (imageTypes.includes(file.type)) {
      resourceType = 'image';
    } else if (videoTypes.includes(file.type)) {
      resourceType = 'video';
    }
    
    console.log('📦 Detectado tipo de arquivo:', file.type, '→ resource_type:', resourceType);
    
    // Aqui leio o nome da minha cloud do Cloudinary
    const cloudName = window.__CLOUD_NAME__ || 'default-cloud';

    // Faço uma requisição para o servidor pedir a assinatura. Preciso disso porque
    // não posso colocar minhas credenciais do Cloudinary no frontend
    UIManager.showStatus('Obtendo permissão para upload...', 'loading');
    let signatureData;
    try {
      signatureData = await ApiClient.getUploadSignature();
    } catch (error) {
      throw new Error(`Falha ao obter assinatura: ${error.message}`);
    }

    // --- VALIDAR RESPOSTA DA ASSINATURA ---
    if (!signatureData.signature || !signatureData.api_key || !signatureData.timestamp) {
      throw new Error('Dados de assinatura incompletos');
    }

    // --- FAZER UPLOAD ---
    UIManager.showStatus('Enviando arquivo...', 'loading');
    let cloudinaryResponse;
    try {
      cloudinaryResponse = await ApiClient.uploadToCloudinary(file, signatureData, resourceType);
    } catch (error) {
      // Uso a função serializeError pra garantir que sempre tenho string legível
      throw new Error(FileValidator.serializeError(error) || 'Falha no upload');
    }

    // --- VALIDAR RESPOSTA DO CLOUDINARY ---
    const { public_id, format, version, resource_type: cloudinaryResourceType } = cloudinaryResponse;
    if (!public_id) {
      throw new Error('Cloudinary retornou dados inválidos');
    }

    // Log pra debug - ver o que o Cloudinary retornou
    console.log('📦 Resposta do Cloudinary:', { public_id, format, version, resource_type: cloudinaryResourceType });

    // --- CONSTRUIR URL LONGA ---
    // Uso o resourceType que detectei no início (não o que o Cloudinary retorna)
    // porque já fiz o upload com o tipo correto
    const formatSuffix = format ? `.${format}` : '';
    const longUrl = `https://res.cloudinary.com/${cloudName}/${resourceType}/upload/v${version}/${public_id}${formatSuffix}`;
    
    console.log('🔗 URL construída:', longUrl);

    // Valido se a URL foi construída correctamente e é segura
    if (!FileValidator.isSafeUrl(longUrl)) {
      throw new Error('URL gerada não é segura');
    }

    // --- ENCURTAR LINK ---
    UIManager.showStatus('Criando link curto...', 'loading');
    let slug;
    try {
      slug = await ApiClient.shortenUrl(longUrl);
    } catch (error) {
      throw new Error(`Falha ao encurtar link: ${error.message}`);
    }

    // Validar slug
    if (!slug || typeof slug !== 'string' || slug.length < 3) {
      throw new Error('Slug gerado é inválido');
    }

    const shortUrl = `${window.location.origin}/s/${slug}`;

    // --- REGISTRO DE SUCESSO ---
    safeCapture('upload_success', {
      file_name: file.name,
      file_size: file.size,
      file_type: file.type,
      short_url: shortUrl,
      long_url: longUrl
    });

    // --- EXIBIR RESULTADOS ---
    UIManager.showImagePreview(file);
    UIManager.showQRCode(shortUrl);
    UIManager.showResult(shortUrl);
    UIManager.showStatus('Upload realizado com sucesso!', 'success');

  } catch (error) {
    // Uso serializeError pra garantir que nunca mostro [object Object] pro usuário
    const errorMessage = FileValidator.serializeError(error) || 'Erro desconhecido';

    safeCapture('upload_failed', {
      file_name: file?.name || 'unknown',
      file_size: file?.size || 0,
      error_message: errorMessage
    });

    UIManager.showStatus(`Erro: ${errorMessage}`, 'error');
    console.error('Upload failed:', error);

  } finally {
    UIManager.hideLoading();
  }
};

/**
 * Função para gerar frase aleatória no rodapé
 */
const loadRandomFooter = () => {
  const frasesPessoais = [
    "Feito com ❤️ por Lucas Cassiano.",
    "A 15ª tentativa é a que vale!",
    "Com ❤️, código e alguns loops por Lucas Cassiano."
  ];

  const frasesDeTech = [
    "Trocando bits por sorrisos.",
    "Hospedado na nuvem, com os pés no chão.",
    "Cuidado: este site pode conter traços de código.",
    "Transformando café em código desde 2025.",
    "404: Sono não encontrado.",
    "Versão estável (por enquanto).",
    "Não é mágica, é tecnologia (mas às vezes parece)."
  ];

  const frasesUpae = [
    "Dando um 'upa' nos seus arquivos.",
    "Upaê! Seu link chegou na velocidade de um clique.",
    "Salvando arquivos do limbo do seu desktop.",
    "Conectando meu PC e meu celular, um QR code de cada vez.",
    "Simples. Rápido. Compartilhado."
  ];

  const todasAsFrases = [...frasesPessoais, ...frasesDeTech, ...frasesUpae];
  const fraseAleatoria = todasAsFrases[Math.floor(Math.random() * todasAsFrases.length)];

  const footerElement = document.getElementById('dynamic-footer');
  if (footerElement) {
    footerElement.textContent = fraseAleatoria;
  }
};

/**
 * Inicialização quando DOM está pronto
 * Aqui eu espero o DOM carregar e também o config antes de ativar tudo
 */
document.addEventListener('DOMContentLoaded', async () => {
  // Espero o config carregar antes de qualquer coisa
  await window.configLoaded;
  
  // Carregar frase do rodapé
  loadRandomFooter();

  // Configurar handlers de arquivo
  UIManager.setupDragAndDrop(handleUpload);
  UIManager.setupCopyButton();
  UIManager.setupPaste(handleUpload);

  console.log('✅ Upload interface initialized');
  console.log('✅ Cloud Name:', window.__CLOUD_NAME__);
});