# API do Grupo 5 — Eventos, calendário, dashboard, relatórios e insights

Módulo da API do SISLAR (mesmo Express, Zod, JWT e Swagger; tags **G5 · …** em `/api/docs`).
Cobre a épica E13 do backlog: US-097..100 (eventos, calendário, relatórios de eventos/atendimentos/pessoas) e US-119..128
(dashboard, indicadores, relatórios, exportação e rastreabilidade). **É independente do schema `grupo1`:** usa `public.users`
(login, responsáveis, funcionários, voluntários) e `public.patients` (idosos), as mesmas tabelas das demais rotas da API.

## Arquivos
| Caminho | O que é |
|---|---|
| `sql/grupo5_eventos.sql` | Schema `grupo5`: categorias, eventos, responsáveis, programação, participantes e histórico |
| `sql/grupo5_relatorios.sql` | Indicadores (26), dashboard, relatórios, exportações, arquivos e camada de IA |
| `src/grupo5/*.js` | Rotas (`eventos`, `dashboard`, `relatorios`, `exportacoes`, `ia`), validação e acesso ao banco |
| `src/routes/grupo5/index.js` | Liga o módulo à autenticação real (`requireAuth`/`requirePerm`) |
| `src/docs/openapi.grupo5.js` | Rotas documentadas, juntadas em `openapi.js` |
| `src/lib/permissions.js` | Códigos `evento.*`, `relatorio.*`, `ia.*` |
| `tests/grupo5.api.test.js`, `tests/grupo5.erros.test.js` | Testes de integração e de mapeamento de erros |

## Banco em nuvem e migrações
Na inicialização, a API aplica automaticamente os SQLs do Grupo 5 usando o mesmo `DATABASE_URL` da aplicação. As migrações são serializadas com advisory lock e seus checksums ficam em `public.sislar_schema_migrations`, evitando reaplicar DDL em cada reinício. O usuário do banco precisa ter permissão para criar/alterar objetos no schema `grupo5` e criar a tabela de controle em `public`.

Se a aplicação estiver configurada com `AUTO_MIGRATE_GRUPO5=false`, aplique manualmente **na mesma base que o `DATABASE_URL` da API usa**, nesta ordem (ambos os arquivos são idempotentes e rodam numa transação):
1. `sql/schema.sql` (já aplicado na API: `public.users`, `public.patients`, `public.visits`…)
2. `sql/grupo5_eventos.sql`
3. `sql/grupo5_relatorios.sql`

O comando `npm run db:setup` também prepara o Grupo 5, mas recria os schemas `public`, `grupo2` e `grupo3`; **não o execute em um banco cloud com dados existentes**. Para uma aplicação já existente, faça o deploy da API com `AUTO_MIGRATE_GRUPO5` habilitado (padrão) ou aplique somente os dois SQLs do Grupo 5 manualmente.

`sql/grupo2.sql` e `sql/grupo3.sql` são opcionais: indicadores que dependem deles aparecem como **indisponíveis**
(`valor` nulo e `detalhes.indisponivel = true`) até esses schemas existirem; depois basta reaplicar `grupo5_relatorios.sql`
e chamar `POST /api/dashboard/indicadores/atualizar`. O antigo `sql/grupo5.sql` (que dependia de `grupo1`) não é mais usado.

## Rotas
- **Eventos** `/api/eventos` (lista, criação, detalhe, edição, categorias) e `/api/eventos/:id/participantes` (inscrição, presença, cancelamento).
- **Calendário** `GET /api/calendario?inicio&fim` — eventos + visitas.
- **Dashboard** `/api/dashboard/geral`, `/periodo`, `/indicadores`, `/indicadores/:codigo/historico`, `POST /indicadores/atualizar`.
- **Relatórios** `/api/relatorios/eventos|atendimentos|pessoas-tarefas` (`formato=json|csv|xlsx|pdf`), `/manuais` (CRUD), `/salvos` (CRUD).
- **Exportações** `POST /api/exportacoes` gera **PDF, Excel, CSV ou JSON**, `GET /api/exportacoes/:id/download` baixa o arquivo.
- **Insights** `/api/ia/tendencias`, `/indicadores-autorizados`, `/insights`, `PUT /insights/:id/feedback`, `/politicas`.

`GET /api/dashboard` (sem sufixo) continua sendo o da `operacao.js`.

## Como funciona
- **Identidade:** o id do usuário é o texto de `public.users.id` (ex.: `g2u00`), o mesmo de `GET /api/usuarios`.
  `responsavelIds` aceita esses ids; usuário inexistente ou inativo → 422 listando os ids.
- **Participantes:** `papel` IDOSO usa `referenciaId` = id do idoso (`GET /api/idosos`, ex.: `p01`); FUNCIONARIO/VOLUNTARIO usam o id do usuário;
  CONVIDADO usa só `nome`. Papel não permitido pelo evento, capacidade esgotada e inscrição repetida → 422. Cancelar mantém o histórico.
- **Calendário:** `GET /api/calendario?inicio&fim` reúne eventos e visitas (visitas só para perfis com acesso ao módulo de visitas); filtros `origens`, `idosoId`, `status`.
- **Permissões:** cada rota exige o código da API (ex.: `evento.manage`). Dashboard, tendências e exportações só trazem indicadores
  dos módulos que o perfil acessa (`modulo.idosos`, `modulo.visitas`, `modulo.farmacia`, `modulo.estoque`, `modulo.emergencias`, `modulo.agenda`, tarefas).
- **Histórico:** cada ação relevante no evento grava uma linha em `grupo5.evento_historico` (aparece em `GET /api/eventos/:id`).
- **Erros do banco:** esquema ausente (42P01) vira 500 com mensagem pedindo para aplicar os SQL do grupo 5 (e o detalhe vai para o log).

## Geração de arquivos (PDF e Excel)
- **Relatórios disponíveis:** `indicadores`, `eventos`, `atendimentos`, `pessoas-tarefas`. Exigem `relatorio.export`, `inicio` e `fim`.
- **Dois caminhos:** `GET /api/relatorios/atendimentos?inicio=…&fim=…&formato=pdf` devolve o arquivo direto (os botões "Exportar CSV/Excel/PDF" da tela);
  `POST /api/exportacoes` aceita também `filtros` e `campos` (colunas e ordem) e devolve o registro com o link de download (ou o arquivo, com `?baixar=true`).
- **PDF:** A4 paisagem, cabeçalho com período, filtros, data e autor, tabela com cabeçalho repetido a cada página e rodapé numerado. Limite de 5.000 linhas (acima disso, 422: use Excel).
- **Excel:** aba "Relatório" (painel congelado e filtro) e aba "Indicadores". CSV usa `;` e BOM para abrir direto no Excel em pt-BR.
- **Indicadores nos arquivos:** PDF e Excel trazem a seção de indicadores congelados com definição, fontes e regra de período (US-128).
- **Registro:** o arquivo vai para `grupo5.arquivos` (classificação `RESTRITO`, `sha256`, tamanho) e a exportação passa por `PROCESSANDO` → `CONCLUIDA` (ou `FALHA`).
  O download confere o `sha256` antes de enviar e só o dono baixa.
- **Armazenamento:** disco, em `G5_STORAGE_DIR` (padrão `./uploads`, subpasta `exportacoes/`). Em hospedagem com disco efêmero (ex.: Render sem disco persistente) o arquivo some
  no próximo deploy; o download responde `410` e basta gerar de novo. Para persistir, monte um disco e aponte `G5_STORAGE_DIR` para ele.

## Fora do escopo (não existe no esquema)
- Geração de resumos e respostas de IA (AI-001, AI-003): a API lê e dá feedback sobre `insights_ia`, mas não os cria.

## Testes
```bash
G5_TEST_DATABASE_URL=postgres://usuario@host/banco node --test tests/grupo5.api.test.js
```
Use um banco descartável com `sql/schema.sql` + os dois SQL do grupo 5 (os testes criam e removem usuário, idoso, eventos e relatórios com sufixo único).
