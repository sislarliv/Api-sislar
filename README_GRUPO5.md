# API do Grupo 5 — Eventos, calendário, dashboard, relatórios e insights

Módulo adicionado à API do SISLAR (mesmo Express, Zod, JWT e Swagger). Segue `sql/grupo5.sql`
(o `grupo5_esquema.sql`, sem alterações) e a documentação em `/api/docs` (tags **G5 · …**).

## Arquivos
| Caminho | O que é |
|---|---|
| `sql/grupo5.sql` | Esquema do Grupo 5, como recebido |
| `src/grupo5/*.js` | Rotas (`eventos`, `dashboard`, `relatorios`, `exportacoes`, `ia`), validação e acesso ao banco |
| `src/routes/grupo5/index.js` | Liga o módulo à autenticação real (`requireAuth`/`requirePerm`) |
| `src/docs/openapi.grupo5.js` | 26 rotas documentadas, juntadas em `openapi.js` |
| `src/lib/permissions.js` | Novos códigos: `evento.*`, `relatorio.*`, `ia.*` (gestor com todos; demais perfis com `evento.view`) |
| `src/grupo5/dados.js`, `arquivos.js`, `exportar.js` | Colunas dos relatórios, geradores PDF/XLSX/CSV/JSON e serviço de exportação |
| `tests/grupo5.api.test.js` | 29 testes de integração |

## Rotas
- **Eventos** `/api/eventos` (lista, criação, detalhe, edição, categorias) e `/api/eventos/:id/participantes` (inscrição, presença, cancelamento).
- **Calendário** `GET /api/calendario?inicio&fim` — `grupo5.calendario_do_usuario`.
- **Dashboard** `/api/dashboard/geral`, `/periodo`, `/indicadores`, `/indicadores/:codigo/historico`, `POST /indicadores/atualizar`.
- **Relatórios** `/api/relatorios/eventos|atendimentos|pessoas-tarefas` (`formato=json|csv|xlsx|pdf`), `/manuais` (CRUD), `/salvos` (CRUD).
- **Exportações** `POST /api/exportacoes` gera **PDF, Excel, CSV ou JSON**, `GET /api/exportacoes/:id/download` baixa o arquivo.
- **Insights** `/api/ia/tendencias`, `/indicadores-autorizados`, `/insights`, `PUT /insights/:id/feedback`, `/politicas`.

`GET /api/dashboard` (sem sufixo) continua sendo o da `operacao.js`.

## Como funciona
- **Banco:** `DATABASE_URL` precisa apontar para um banco com o modelo integrado (`grupo1`) e o `sql/grupo5.sql` aplicado.
  O usuário do banco precisa de `EXECUTE` nas funções do `grupo5` (o próprio dono do schema já tem).
- **Identidade:** o login da API usa `public.users` (UUID); o esquema usa `grupo1.usuarios` (bigint).
  A ligação é o **e-mail**. Sem usuário ativo em `grupo1.usuarios` com o mesmo e-mail, as rotas respondem 403.
- **Permissões:** a rota exige o código da API (ex.: `evento.manage`) e, nas consultas que usam funções do banco
  (dashboard, calendário, tendências), o perfil do usuário em `grupo1.perfil_permissoes` também filtra o resultado.
- **Ids:** `responsavelIds`, `pessoaId` e demais referências são ids bigint do `grupo1` (`profissionais.id`, `pessoas.id`).
- **Auditoria:** cada escrita define `app.usuario_id` e `app.motivo` na transação; o histórico do evento sai de `vw_evento_historico`.
- **Erros do banco:** regras de trigger (papel não permitido, capacidade, cancelamento sem motivo) viram 422 com a mensagem do banco.

## Geração de arquivos (PDF e Excel)
- **Relatórios disponíveis:** `indicadores`, `eventos`, `atendimentos`, `pessoas-tarefas`. Exigem `relatorio.export`, `inicio` e `fim`.
- **Dois caminhos:** `GET /api/relatorios/atendimentos?inicio=…&fim=…&formato=pdf` devolve o arquivo direto (os botões "Exportar CSV/Excel/PDF" da tela);
  `POST /api/exportacoes` aceita também `filtros` e `campos` (colunas e ordem) e devolve o registro com o link de download (ou o arquivo, com `?baixar=true`).
- **PDF:** A4 paisagem, cabeçalho com período, filtros, data e autor, tabela com cabeçalho repetido a cada página e rodapé numerado. Limite de 5.000 linhas (acima disso, 422: use Excel).
- **Excel:** aba "Relatório" (painel congelado e filtro) e aba "Indicadores". CSV usa `;` e BOM para abrir direto no Excel em pt-BR.
- **Indicadores nos arquivos:** PDF e Excel trazem a seção de indicadores congelados com definição, fontes e regra de período (US-128).
- **Registro:** o arquivo vai para `grupo1.arquivos` (classificação `RESTRITO`, `sha256`, tamanho) e a exportação passa por `PROCESSANDO` → `CONCLUIDA` (ou `FALHA`).
  O download confere o `sha256` antes de enviar e só o dono baixa.
- **Armazenamento:** disco, em `G5_STORAGE_DIR` (padrão `./uploads`, subpasta `exportacoes/`). Em hospedagem com disco efêmero (ex.: Render sem disco persistente) o arquivo some
  no próximo deploy; o download responde `410` e basta gerar de novo. Para persistir, monte um disco e aponte `G5_STORAGE_DIR` para ele.

## Fora do escopo (não existe no esquema)
- Geração de resumos e respostas de IA (AI-001, AI-003): a API lê e dá feedback sobre `insights_ia`, mas não os cria.

## Testes
```bash
G5_TEST_DATABASE_URL=postgres://usuario@host/banco node --test tests/grupo5.api.test.js
```
Use um banco descartável com `grupo1` + `grupo5` (os testes criam usuários, eventos e relatórios com sufixo único).
