/**
 * Configuração Global do Aplicativo
 * 
 * Aqui eu leio as informações sensíveis que o servidor injetou como metatags.
 * Isso garante que nenhuma chave secreta fica hardcoded no repositório público.
 * 
 * Fluxo:
 * 1. O servidor (Netlify) injeta metatags com as chaves do ambiente
 * 2. Este script lê as metatags ao carregar
 * 3. Popula window.__CLOUD_NAME__ para uso no resto da aplicação
 * 4. Se alguma chave tiver faltando, fico com um valor de desenvolvimento
 */

/**
 * Configuração Global
 * 
 * Busca as variáveis de ambiente públicas do backend sem expor credenciais no código.
 */

window.trackEvent = function(name) {
  if (typeof name === 'string' && typeof window.umami?.track === 'function') {
    try {
      window.umami.track(name);
    } catch {}
  }
};

window.configLoaded = (async function() {
  try {
    // Busco as configs do backend
    const response = await fetch('/.netlify/functions/config');
    const config = await response.json();
    
    // Populo a variável global usada no upload
    window.__CLOUD_NAME__ = config.cloudName || 'demo-cloud';
    
    // Aviso se tá usando config fake de desenvolvimento
    if (window.__CLOUD_NAME__ === 'demo-cloud') {
      console.warn('Usando config de desenvolvimento');
    }
    
    return true;
  } catch (error) {
    console.error('Erro ao carregar config:', error);
    // Fallback pra valores de desenvolvimento se der erro
    window.__CLOUD_NAME__ = 'demo-cloud';
    return false;
  }
})();
