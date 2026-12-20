-- Hardening da tabela public.links (PostgreSQL / Supabase)
-- Execute primeiro o Bloco 1 (diagnóstico read-only) e valide 0 anomalias antes do Bloco 2.

-- ============================================================================
-- BLOCO 1: DIAGNÓSTICO PRÉVIO (READ-ONLY)
-- ============================================================================

-- 1.1 Verificar slugs duplicados
SELECT slug, COUNT(*) AS total
FROM public.links
GROUP BY slug
HAVING COUNT(*) > 1
ORDER BY total DESC;

-- 1.2 Verificar registros com slug NULL ou vazio
SELECT id, slug, original_url, created_at
FROM public.links
WHERE slug IS NULL OR btrim(slug) = '';

-- 1.3 Verificar registros com original_url NULL, vazio ou fora do padrão http(s)
SELECT id, slug, original_url, created_at
FROM public.links
WHERE original_url IS NULL
   OR btrim(original_url) = ''
   OR original_url !~* '^https?://.+';

-- 1.4 Verificar constraints e índices atuais da tabela public.links
SELECT conname, contype, pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE conrelid = 'public.links'::regclass;

SELECT indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public' AND tablename = 'links';

-- 1.5 Verificar grants atuais de anon e authenticated em public.links
SELECT grantee, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name = 'links'
  AND grantee IN ('anon', 'authenticated')
ORDER BY grantee, privilege_type;

-- 1.6 Verificar status de RLS e políticas existentes
SELECT relname, relrowsecurity, relforcerowsecurity
FROM pg_class
WHERE oid = 'public.links'::regclass;

SELECT policyname, cmd, roles, qual, with_check
FROM pg_policies
WHERE schemaname = 'public' AND tablename = 'links';


-- ============================================================================
-- BLOCO 2: ENDURECIMENTO (EXECUTAR SOMENTE APÓS VALIDAR O BLOCO 1)
-- Pré-requisito: 0 slugs duplicados, 0 slugs NULL/vazios, 0 original_url inválidas.
-- ============================================================================

/*
BEGIN;

-- 2.1 Garantir NOT NULL em slug e original_url
ALTER TABLE public.links
  ALTER COLUMN slug SET NOT NULL,
  ALTER COLUMN original_url SET NOT NULL;

-- 2.2 Garantir unicidade de slug no banco (evita race conditions e dispara 23505)
ALTER TABLE public.links
  ADD CONSTRAINT links_slug_unique UNIQUE (slug);

-- 2.3 Garantir que original_url seja uma URL http(s) válida
-- (Se quiser restringir apenas a HTTPS, troque '^https?://.+' por '^https://.+')
ALTER TABLE public.links
  ADD CONSTRAINT links_original_url_http_check
  CHECK (original_url ~* '^https?://.+');

-- 2.4 Remover privilégios destrutivos excessivos do papel anon
-- (O Upaê só precisa de SELECT para redirect e INSERT para shorten)
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.links FROM anon;

-- Opcional: confirmar explicitamente o mínimo necessário para anon
GRANT SELECT, INSERT ON TABLE public.links TO anon;

-- 2.5 (Opcional / Revisar) Se RLS estiver ativo, confirme que existem apenas
-- políticas de SELECT e INSERT para anon, sem políticas de UPDATE/DELETE.
-- Exemplo de referência (ajuste conforme o schema atual antes de descomentar):
-- ALTER TABLE public.links ENABLE ROW LEVEL SECURITY;
-- CREATE POLICY "anon_select_links" ON public.links FOR SELECT TO anon USING (true);
-- CREATE POLICY "anon_insert_links" ON public.links FOR INSERT TO anon WITH CHECK (original_url ~* '^https://.+');

COMMIT;
*/
