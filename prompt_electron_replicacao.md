# Prompt Pronto para a IA do Projeto Electron + React

> [!TIP]
> Copie todo o bloco abaixo e envie para a IA no seu repositório **Electron + React**, anexando (ou indicando o caminho de) [boodfy_complete_feature_spec.md](file:///C:/Users/gusch/.gemini/antigravity/brain/f1d9c00a-1661-4ef5-959f-b2f1ee76ec18/boodfy_complete_feature_spec.md) e a pasta pronta de algoritmos TypeScript puros `electron-core-kit/` (contendo `types.ts`, `colors.ts`, `drawing-geometry.ts`, `pdf-highlight-geometry.ts`, `audiobook-text.ts`, `study-chapters.ts`, `chapter-tree.ts`, `chapter-cropper.ts` e `book-status.ts`).

---

```markdown
Você vai evoluir este software desktop em **Electron + React** para replicar com fidelidade total as funcionalidades do **Boodfy** descritas na especificação anexada (`boodfy_complete_feature_spec.md`), com foco especial na experiência de **leitura de PDF/livros**.

### REGRA #1 — AUDITORIA ANTES DE CODIFICAR (NÃO REFAÇA O QUE JÁ EXISTE!)
Este projeto Electron + React **já possui várias funcionalidades implementadas**. Antes de escrever ou alterar qualquer código:
1. Explore o repositório atual e monte uma **Matriz de Comparação (Gap Matrix)** comparando cada item da especificação com o que já existe aqui, classificando em:
   - **Já existe completo** (manter intacto, não quebrar nem duplicar)
   - **Existe parcialmente / pode ser aprimorado** (apontar exatamente a diferença técnica)
   - **Não existe ainda** (implementar fielmente conforme a especificação)
2. Reaproveite a arquitetura, store, rotas, estilos e padrões de IPC já existentes no projeto Electron.
3. **Use diretamente os módulos TypeScript puros** fornecidos na pasta `electron-core-kit/` (`drawing-geometry.ts`, `pdf-highlight-geometry.ts`, `audiobook-text.ts`, `study-chapters.ts`, `chapter-tree.ts`, `chapter-cropper.ts`, `book-status.ts`, `colors.ts`, `types.ts`) — eles são 100% independentes de framework (zero React Native) e já têm toda a matemática, geometria, reparo de capitulares e filtros validados por testes. Adapte apenas imports/tipos caso o projeto já possua schemas equivalentes.

### REGRA #2 — PRIORIDADES DE ENGENHARIA
Siga rigorosamente esta ordem de prioridade:
1. **Qualidade e fidelidade funcional** (zero bugs visuais, zero piscadas ao virar página, zero pontos perdidos ao dar zoom, zero sobreposição de grifos).
2. **Desempenho e fluidez (60/120 FPS)** (animações estritamente em GPU `transform`/`opacity`, cache LRU de canvas com liberação explícita de memória, debounce de gravação em disco por arquivo isolado por livro, streaming por range de 256 KB via IPC + Node `fs` para PDFs grandes de 50 MB–500 MB+).
3. **UI limpa, minimalista, responsiva e acessível** (contraste WCAG AA nos temas Dark AMOLED, Light e Sepia; foco no conteúdo; controles com alvos confortáveis e suporte completo a teclado + mouse + trackpad + touchscreen/caneta).

### REGRA #3 — ADAPTAÇÕES NATIVAS PARA DESKTOP (ELECTRON + REACT)
Ao replicar os recursos do leitor no desktop, mantenha o comportamento idêntico ao Boodfy mas ergonômico para desktop:
- **Renderização PDF**: use `pdfjs-dist` direto no Renderer com `PDFDataRangeTransport` lendo blocos de `256 KB` via IPC no Main Process (`fs.promises.open` + `fileHandle.read`), mantendo o tema da folha de leitura (`original` / `sepia` / `dark`) **desacoplado** do tema da UI do app com os filtros CSS exatos da especificação.
- **Virada de página 3D física (Page-Curl)**: replique as 5 camadas ópticas (`#under-layer` com `#under-hl-layer` + `#under-ink-canvas`, `#cast-shadow`, `#front-clip/#front-face` com counter-translate, `#flap-under-shadow`, `#curl-flap` com ghost espelhado `scaleX(-1)`, `#spine-gutter`), acionada por arraste, clique nas setas ou teclas `←`/`→`, respeitando `prefers-reduced-motion`.
- **Grifos sem sobreposição e sem piscar**: índice por página em memória (`highlightsByPage`), camada `#hl-layer` nunca ocultada durante a virada + `#under-hl-layer` na página de baixo, subtração geométrica estrita entre todas as cores, numeração sequencial `#1, #2...` e vínculo com o Caderno.
- **Modo Caderno (Escrever/Desenhar na página) + Zoom Focal**:
  - `PointerEvents` unificados: botão esquerdo / caneta (`pen`) / 1 dedo escreve com curvas Bézier quadráticas (Caneta, Marca-texto, Borracha por traço, 5 cores adaptativas ao tema, 3 espessuras, Undo/Redo de 40 passos, Limpar página reversível, setas `< pág/total >` no dock de desenho, reset de zoom `100%`).
  - **Zoom focal + Pan**: 2 dedos em touchscreen/trackpad, `Ctrl + Scroll` (pinch-zoom no Chromium/Electron) ou `Espaço + Arraste` fazem zoom focal (`1.0×`–`4.0×` no PDF, `1.0×`–`2.8×` no Reflow) e pan suave. Se um toque de 1 dedo começou há `< 200ms` (ou `< 14` pontos) antes do 2º dedo encostar, **descarte o traço provisório** para nunca deixar pontos acidentais.
  - Persistência isolada por livro em `userData/drawings/<bookId>.json` com debounce de `220ms` e limpeza ao excluir o livro.
- **Modo Texto Fluido (Reflow)**: reconstrução inteligente de parágrafos + `repairSplitDropCapsInText` (reparo de letras capitulares grandes de 1–4+ linhas sem juntar artigos isolados).
- **UI Limpa + Auto-Hide no Modo Foco**:
  - Header minimalista: apenas **Voltar**, **Título do livro / capítulo** e **Ouvir áudio**.
  - Dock inferior flutuante com sombra suave (`box-shadow` sem artefatos de fade): `Página X de Y · Z%`, `[<]` + slider + `[>]`, e **apenas 3 botões principais** (`Capítulos`, `Estudar`, `Opções`).
  - Popup flutuante ascendente (`Opções`): destaque **Escrever na página**, grade 2×2 simétrica (**Grifar texto**, **Caderno**, **Aparência**, **Marcadores**), seletor segmentado `PDF Original | Texto Fluido` e toggle **Mostrar/Ocultar tinta** quando houver desenhos.
  - Auto-hide de **4 segundos** de inatividade durante leitura (pausa em desenho, grifo, popup aberto, slider em uso ou modais; continua ativo enquanto o mini-player de áudio toca) + `Esc` fecha popup / sai do modo desenho ou grifo.
- **Audiolivro Offline (Sherpa-ONNX + Supertonic 3)** (se ainda não existir):
  - Download sob demanda dos 7 arquivos do repositório `csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11` em `userData/tts-models/supertonic-3/` (0 MB no instalador base), velocidade base calibrada em `1.15×` (`1.0×` UI = `1.15×` real), modo rápido `5 steps` padrão, 4 vozes curadas por idioma, normalização PT-BR + reparo de capitulares, extração direta de texto sem sair do modo PDF, preload estrito de **+1 página** (`page + 1`, nunca `page + 2`), mini-player responsivo sem colisão com docks/popups e controles de mídia do SO.

### REGRA #4 — PLANO EM ETAPAS E VERIFICAÇÃO
1. Primeiro apresente a **Matriz de Comparação** (o que já existe vs. o que falta) e o plano ordenado de implementação.
2. Implemente módulo por módulo de forma limpa, bem componentizada e tipada em TypeScript estrito.
3. Ao final de cada etapa, rode `typecheck`, `build` e testes unitários nos algoritmos puros (incluindo geometria de desenho, não-sobreposição de grifos, reparo de capitulares e recorte de capítulos), garantindo 0 erros e 0 regressões nas funcionalidades que o projeto já tinha.
```
