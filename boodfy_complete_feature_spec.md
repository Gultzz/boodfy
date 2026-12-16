# Especificação Técnica e Funcional Completa — Boodfy (Foco Profundo no Leitor de PDF/Livros)

> [!NOTE]
> Este documento descreve em profundidade **como cada funcionalidade do Boodfy funciona**, incluindo modelos de dados, algoritmos, fórmulas matemáticas, regras de estado, filtros visuais, interações e detalhes de UX/performance. Foi estruturado para que outra IA consiga **comparar com o seu software Electron + React existente** e replicar com fidelidade idêntica tudo o que ainda não existe nele.

---

## 1. Arquitetura Geral & Mapa de Equivalência para Electron + React

| Camada no Boodfy Mobile (React Native / Expo) | Equivalente Direto Recomendado no Electron + React |
| :--- | :--- |
| `PdfWebView` (HTML + `pdf.js` 3.11.174 + range bridge) | Componente React usando `pdfjs-dist` direto no Renderer com `PDFDataRangeTransport` ligado via `ipcRenderer.invoke('pdf:readRange', ...)` ao Node `fs.promises.open` no Main Process (zero limite de ponte base64 — pode transferir `Uint8Array` direto via structured clone!). |
| `ReflowPageView` (Reanimated + Gesture Handler + SVG) | Componente React com CSS GPU transforms (`translate3d` / `scaleX` / `opacity`) + `requestAnimationFrame` ou Framer Motion / CSS transitions + camada `<svg>` absoluta sobre o conteúdo rolável. |
| `storage.ts` (AsyncStorage + `expo-file-system` por livro) | `electron-store` / SQLite / arquivos JSON em `app.getPath('userData')`: metadados leves em JSON principal e **arquivos isolados por livro** em `pages/<bookId>.json` e `drawings/<bookId>.json`. |
| `expo-secure-store` (chaves de API de IA) | `safeStorage.encryptString` / `decryptString` do Electron Main Process. |
| `react-native-sherpa-onnx` + Supertonic 3 Int8 ONNX | `sherpa-onnx-node` (ou processo worker em Node/Python/ONNX Runtime Web/Node) rodando o mesmo modelo `csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11` baixado sob demanda em `userData/tts-models/supertonic-3/`. |
| Toque 1 dedo (escrever) / 2 dedos (zoom) | `PointerEvents` unificados: `pointerType === 'pen'` ou 1 toque/mouse-esquerdo no modo desenho escreve; **2 dedos em touchscreen/trackpad**, `Ctrl + Wheel` (pinch-zoom no Electron/Chromium) ou `Space + Drag` / botão do meio fazem zoom focal e pan. |
| Haptics / Safe Area / BackHandler | Substituir por feedback visual sutil, atalhos de teclado (`←`/`→`, `Esc` fecha popup/modo desenho/grifo, `Ctrl+Z`/`Ctrl+Y` undo/redo, `Ctrl+0` reset zoom, `Space` play/pause audiolivro). |

---

## 2. Design System & Temas Desacoplados (App vs. Leitura)

Um pilar central do Boodfy é que o **tema da interface do app (`ThemeMode`)** e o **tema da folha de leitura (`ReadingThemeMode`)** são **100% independentes**: o usuário pode usar o app em Dark AMOLED enquanto lê o PDF nas cores originais sem filtro, ou em Sépia.

### 2.1. Paletas da Interface (`ThemeMode`: `'dark' | 'light' | 'sepia'`)
- **Dark AMOLED**: `bg: #09090b`, `surface: #121215`, `surfaceElevated: #1a1a1f`, `border: #27272a`, `text: #fafafa`, `textSecondary: #a1a1aa`, `textMuted: #71717a`, `primary: #6366f1`, `accent: #10b981`, `danger: #f43f5e`, `warning: #f59e0b`.
- **Light**: `bg: #f8fafc`, `surface: #ffffff`, `surfaceElevated: #f1f5f9`, `border: #e2e8f0`, `text: #0f172a`, `textSecondary: #475569`, `textMuted: #64748b`, `primary: #4f46e5`, `accent: #059669`, `danger: #e11d48`, `warning: #d97706`.
- **Sepia**: `bg: #fbf0d9`, `surface: #f4e5c3`, `surfaceElevated: #ecdab2`, `border: #dec99d`, `text: #433422`, `textSecondary: #634f36`, `textMuted: #786144`, `primary: #9c5b24`, `accent: #477a43`, `danger: #b33939`, `warning: #b8621b`.

### 2.2. Filtros Visuais do Canvas PDF (`ReadingThemeMode`: `'original' | 'sepia' | 'dark'`)
Aplicados **somente** ao `<canvas>` do PDF (e nunca à camada de grifos nem à camada de tinta desenhada, que usam cores próprias calibradas):

| `readingTheme` | `pageBg` | CSS `filter` no PDF canvas | `mix-blend-mode` | Comportamento |
| :--- | :--- | :--- | :--- | :--- |
| `'original'` | `#ffffff` | `none` | `normal` | Cores 100% originais do PDF, sem nenhum filtro. |
| `'sepia'` | `#fbf0d9` | `sepia(0.30) contrast(0.97) brightness(0.98)` | `multiply` | Papel quente natural mantendo nitidez do texto. |
| `'dark'` | `#09090b` | `invert(0.965) hue-rotate(180deg) contrast(1.04)` | `lighten` | Fundo preto profundo preservando matizes de imagens/gráficos. |

> [!TIP]
> A troca de tema de leitura é aplicada em **0 ms** atualizando estilos CSS/canvas em tempo real, **sem recarregar o documento PDF**.

---

## 3. Subsistema de Leitura de PDF e Livros (`ReaderScreen`) — Detalhamento Completo

### 3.1. Motor de Streaming de PDF Sob Demanda (Performance para Arquivos de 5 MB a 500 MB+)
Para abrir PDFs pesados instantaneamente e sem explodir memória RAM:
1. **Inspeção O(1)**: lê apenas o tamanho em bytes (`fileSize`) antes de abrir o documento.
2. **Range Streaming (`PDFDataRangeTransport`)**:
   - Tamanho do bloco: `PDF_RANGE_CHUNK_SIZE = 256 KB` (`262144` bytes).
   - No Electron, o `PDFDataRangeTransport.requestDataRange(begin, end)` faz leitura posicional direta via `fileHandle.read(buffer, 0, length, begin)` no Main Process e entrega o `Uint8Array` direto ao `pdf.js`.
   - Emite estatísticas contínuas (`totalBytesStreamed`, `currentRangeLoaded`, `currentRangeTotal`) para barra de progresso determinística (`10% -> 95%`) no carregamento inicial.
3. **Perfil Adaptativo de Memória e Canvas**:
   - PDF normal (`<= 15 MB`): `MAX_CACHE = 5` páginas em canvas offscreen, `MAX_DPR = 2.0`, `MAX_CANVAS_PIXELS = 4.200.000`.
   - PDF pesado (`> 15 MB`): `MAX_CACHE = 3`, `MAX_DPR = 1.75`, `MAX_CANVAS_PIXELS = 3.200.000`.
   - Modo ultra-pesado (`> 60 MB` ou após recuperação de crash): `MAX_CACHE = 1`, `MAX_DPR = 1.5`, `MAX_CANVAS_PIXELS = 2.400.000`, prefetch desativado.
   - **Cap estrito de pixels RGBA**: se `unscaledW * scale * unscaledH * scale > MAX_CANVAS_PIXELS`, reduz `scale *= Math.sqrt(MAX_CANVAS_PIXELS / estPixels)` para evitar OOM em pôsteres/scans gigantes.
   - Ao despejar uma página do cache LRU, zera explicitamente `canvas.width = 0; canvas.height = 0` e chama `page.cleanup()` para liberar memória de GPU/bitmap imediatamente.
4. **Prefetch Inteligente de Vizinhos**:
   - Após pintar `pageNum`: agenda `prefetchNeighbor(pageNum + 1)` em **55 ms** e `prefetchNeighbor(pageNum - 1)` em **185 ms** (somente quando não há render ativo).
5. **Extração de Texto Cooperativa vs. Sob Demanda**:
   - PDFs leves (`<= 15 MB` e `<= 250` páginas): extrai texto de todas as páginas em segundo plano cooperativamente (pausa se uma página estiver renderizando, cede `12 ms` entre páginas).
   - PDFs pesados (`> 15 MB` ou `> 250` páginas): **não** varre o livro inteiro na abertura. Extrai sob demanda uma janela compacta de **12 páginas** (`currentPage - 1 .. currentPage + 11`) ao abrir Modo Texto Fluido, ou extrai apenas a página solicitada (15–40 ms direto do `pdfDoc` já aberto) para Audiolivro ou Quiz.
6. **Indexação em Segundo Plano**:
   - Na primeira abertura (ou se `pdfIndexVersion < 4`), extrai capa da página 1 em JPEG base64 (salva em disco), metadados (`Title`/`Author` com decodificação UTF-16BE BOM) e árvore de sumário v3 (seção 3.8).

---

### 3.2. Animação 3D Física de Virada de Página (Page-Curl GPU em 60/120 FPS)
Funciona tanto no **Modo PDF** quanto no **Modo Texto Fluido**, acionada por **arraste horizontal** ou por **clique nos botões/setas** de página anterior/próxima (e também na troca automática do audiolivro).

#### Estrutura de Camadas (Ordem de Z-Index)
```mermaid
flowchart TB
  W["#page-wrap (container da página)"]
  U["z:1 #under-layer (página de baixo: under-canvas + under-hl-layer + under-ink-canvas)"]
  CS["z:2 #cast-shadow (sombra projetada da dobra sobre a página de baixo)"]
  FC["z:3 #front-clip (overflow: hidden, translateX(-offset))"]
  FF["#front-face (translateX(+offset): pdf-canvas + hl-layer + ink-canvas + front-fold-shade)"]
  FUS["z:4 #flap-under-shadow (sombra da aba virada sobre a folha da frente)"]
  CF["z:5 #curl-flap (verso cilíndrico do papel + back-ghost-canvas scaleX(-1) + brilho especular)"]
  SG["z:6 #spine-gutter (vinco da lombada esquerda)"]
  W --> U
  W --> CS
  W --> FC --> FF
  W --> FUS
  W --> CF
  W --> SG
```

#### Matemática Exata da Dobra (100% GPU `transform` e `opacity` — zero layout reflow!)
Dado o progresso normalizado `p` em `[0, 1]` (onde `p = 0` é página fechada/atual visível e `p = 1` é página completamente virada para a esquerda) e largura da folha `w`:
- `offset = w * p`
- `foldX = w * (1 - p)` (posição X da crista da dobra)
- `arc = Math.sin(p * Math.PI)` (curva em arco: `0` no início/fim, `1` no meio da virada)
- **Largura cilíndrica da aba virada**: `backFlapW = w * (0.31 * arc * (0.65 + 0.35 * p))`
- **Posição esquerda da aba**: `backFlapLeft = Math.max(0, foldX - backFlapW)`

Aplicações por frame (em `requestAnimationFrame`):
1. **Máscara de recorte sem distorcer o texto (Counter-Translate Clip)**:
   - `#front-clip`: `transform: translate3d(-offset, 0, 0)` (corta tudo à direita de `foldX`)
   - `#front-face`: `transform: translate3d(+offset, 0, 0)` (cancela o deslocamento, mantendo pixels da folha da frente fixos no lugar!)
2. **Escurecimento da curvatura frontal (`#front-fold-shade`, largura 34px)**:
   - Posição: `translate3d(foldX - 34, 0, 0)`, `opacity = 0.28 + arc * 0.65`, gradiente horizontal transparente -> `rgba(0,0,0,0.16)`.
3. **Aba do verso do papel (`#curl-flap`, largura base 100–120px escalada via `scaleX`)**:
   - Fundo adaptado ao tema (`#f7f4ec` original, `#f3e3c2` sépia, `#17171c` escuro) + gradiente cilíndrico simulando brilho especular no topo da curva + `back-ghost-canvas` (cópia espelhada `scaleX(-1)` com `opacity: 0.085` simulando transparência real da tinta no verso do papel!).
   - Posição: `translate3d(backFlapLeft, 0, 0) scaleX((backFlapW + 0.85) / baseW)`.
4. **Sombra sob a aba levantada (`#flap-under-shadow`, largura 26px)**:
   - Posição: `translate3d(backFlapLeft - 26, 0, 0)`, `opacity = min(1, arc * 1.05) * min(1, backFlapLeft / 18)`.
5. **Sombra projetada sobre a folha revelada (`#cast-shadow`, largura 78px)**:
   - Posição: `translate3d(foldX - 0.5, 0, 0) scaleX(0.55 + arc * 0.65)`, `opacity = min(1, arc * 1.15)`.
6. **Vinco da lombada esquerda (`#spine-gutter`, largura 18px)**:
   - `opacity = 0.30 + arc * 0.70` enquanto `0.005 < p < 0.995`.

#### Regras de Interação e Zero Pulo (Zero-Jump Handover)
- **Direção `+1` (próxima página)**: página atual fica no `#front-face`; página `N+1` vai para `#under-layer`; `p` anima de `0 -> 1`.
- **Direção `-1` (página anterior)**: página atual vai para `#under-layer`; página `N-1` vai para `#front-face`; `p` anima de `1 -> 0` (desenrolando da esquerda para a direita!).
- **Limites (pág. 1 ou última)**: efeito **rubber-band** (`translateX` amortecido até `±22px` e mola de volta em `190ms`).
- **Critério de commit no arraste**: confirma virada se `p > 0.25` (ou puxado `> 0.25` ao voltar) **OU** velocidade de flick ultrapassar o limiar (`|vx| > 0.32 px/ms`) com `p > 0.05`. Duração restante adaptada à velocidade (`130ms..340ms`, ease-out cúbico). Clique em botão usa `400–410ms` com curva `cubic-bezier(0.22, 0.61, 0.36, 1)`.
- **Troca síncrona sem piscar**: ao terminar `p = 1` (ida), copia pixels de `toEntry` para `visibleCanvas`, sincroniza `#hl-layer` e `#ink-canvas` para `toPage` e oculta `#under-layer` **no mesmo tick síncrono antes do próximo paint**. Cliques rápidos consecutivos finalizam a virada atual instantaneamente e enfileiram a próxima sem perder cliques.
- **Acessibilidade (`prefers-reduced-motion`)**: substitui o page-curl 3D por fade suave de `150ms`.

---

### 3.3. Modo Texto Fluido (Reflow) + Reparo Inteligente de Capitulares (Drop Caps)
Permite alternar qualquer PDF entre **PDF Original** e **Texto Fluido** com tipografia confortável:
1. **Reparo de Capitulares (Drop Caps) em 2 camadas (Geométrica + Textual)**:
   - Resolve o problema clássico de PDFs onde uma letra inicial grande ocupa 1, 2, 3 ou 4+ linhas (ex.: `V` grande ao lado de `ocê`, `melhores`, `anos`), que normalmente extrai como `"V\nocê..."` ou `"ocê...\nmelhores...\nanos...\nV"`.
   - **Camada Geométrica (durante extração do PDF)**: identifica um item de 1 letra maiúscula com altura de fonte significativamente maior (`>= 1.45×` da mediana) posicionado à esquerda de 1..5 linhas cujo topo/base se sobrepõem verticalmente ao `dropCap` e realoca a letra no início da 1ª linha adjacente.
   - **Camada Textual (`repairSplitDropCapsInText`)**: corrige inclusive textos já em cache cobrindo 3 padrões: (1) letra maiúscula isolada numa linha antes da continuação; (2) parágrafo começando em minúscula seguido 1..5 linhas depois pela letra isolada; (3) consoante maiúscula + espaço + fragmento minúsculo.
   - **Regra cautelosa de junção (`shouldJoinDropCapWithoutSpace`)**:
     - Nunca junta com palavras em Title Case (`"V Maria"`).
     - Consoantes não-isoladas (`V`, `N`, `P`, etc.) juntam sem espaço (`V` + `ocê` -> `Você`).
     - Letras que podem ser palavras reais de 1 letra (`A, O, E, É, À, I, Y, U, Ô`) só juntam sem espaço se a continuação for claramente um fragmento sem vogal, cluster consonantal inicial (`mb`, `nt`, `ss`, `lh`, `nh`, etc.) ou estiver na lista de fragmentos válidos (`A`+`gora`, `O`+`utro`, `E`+`stá`, `I`+`magine`), preservando intactas frases como `"A vida"`, `"O segredo"`, `"É preciso"`, `"I have"`.
2. **Reconstrução Determinística de Parágrafos (`splitIntoReflowParagraphs`)**:
   - Preserva quebras duplas (`\n\n`).
   - Reúne palavras quebradas por hífen no fim da linha (`palavra-\ncontinua` -> `palavracontinua`).
   - Quebra novo parágrafo quando a linha seguinte inicia lista/bullet ou inicia maiúscula após final de sentença (`.!?…:`) ou linha curta (`<= 72%` do percentil 80).
   - Destaca automaticamente títulos de capítulos/partes/seções (`< 95` chars com prefixo `Capítulo / Chapter / Parte / Seção / Módulo`) com fonte `+5pt` e linha decorativa (`36×3px`) na cor primária.
3. **Controles de Tipografia**: tamanho da fonte (`14pt`–`28pt`), 3 níveis de entrelinha (`Compacto 1.45`, `Confortável 1.65`, `Amplo 1.90`), largura máxima editorial centralizada (`maxWidth: 680px`).

---

### 3.4. Grifos Visuais Inteligentes (PDF & Texto Fluido) — Sem Sobreposição e Sem Piscar

#### Modelo de Dados (`BookHighlight`)
```ts
export type HighlightColor = 'amber' | 'emerald' | 'indigo' | 'rose';

export interface PdfHighlightRect {
  x: number; y: number; w: number; h: number; // Coordenadas normalizadas 0..1
}

export interface BookHighlight {
  id: string;
  bookId: string;
  page: number;           // 1-based
  labelNumber: number;    // Numeração sequencial por livro (#1, #2, #3...)
  chapterTitle?: string;
  color: HighlightColor;
  // Localização no Modo Texto Fluido:
  paragraphIndex?: number;
  startOffset?: number;
  endOffset?: number;
  // Localização no Modo PDF (zero texto extraído salvo, apenas retângulos visuais):
  pdfRects?: PdfHighlightRect[];
  sourceMode: 'pdf' | 'reflow';
  createdAt: string;
}
```

#### Motor Geométrico de Word-Snapping no PDF (`pdf-highlight-geometry.ts`)
1. **Detecção de fontes com codificação customizada (ToUnicode quebrado)**: detecta glifos em faixas C0/PUA (`\u0000-\u001F`, `\uE000-\uF8FF`, `\uFFFD`) e usa a caixa geométrica real do PDF em vez de `measureText` ou split por espaço, evitando letras cortadas.
2. **Métricas reais de fonte**: usa `ascent` (`0.76..1.06`) e `descent` reais de cada fonte embutida para alinhar o retângulo verticalmente sobre a linha.
3. **Compensação de texto justificado (`Tw`)**: calibra a razão empírica de largura por fonte (mediana de até 24 amostras de palavras simples) para que palavras no meio de linhas justificadas não desviem horizontalmente.
4. **Filtro de ruído**: ignora espaços sintéticos de altura `0` e marcas d'água inclinadas (`> 20°`).
5. **Snap estrito a texto real**: arrastar no espaço em branco **nunca** cria grifo vazio; pré-visualização ao vivo em 60/120 FPS usando pool reutilizável de elementos DOM (zero GC).

#### Invariante Estrita de Não-Sobreposição (Todas as Cores)
- **PDF**: `subtractOverlappingPdfRects(newRects, existingPageRects)` recorta geometricamente qualquer interseção horizontal na mesma linha (independente da cor). Se o novo arraste cair 100% sobre grifos existentes, retorna vazio e exibe toast avisando *"Trecho já grifado"*.
- **Reflow**: `TextHighlightPickerSheet` tokeniza o parágrafo em palavras, trava visualmente palavras já pertencentes a outros grifos e `hasReflowOffsetOverlap(start, end, existing)` bloqueia qualquer colisão de intervalo semi-aberto `[start, end)`.

#### Renderização Zero-Flicker em Viradas de Página
- **Índice por página em memória**: todos os grifos do livro são enviados agrupados por página (`highlightsByPageMap`) **apenas quando há criação/edição/exclusão** (nunca ao trocar de página!).
- **Dupla camada**: `#hl-layer` fica permanentemente visível dentro de `#front-face` (nunca recebe `visibility: hidden`!) e `#under-hl-layer` pinta os grifos da página revelada em `#under-layer` antes do 1º frame do curl.
- **Badges interativos**: cada grifo exibe `#1` (ou `#1 ✎` se tiver nota vinculada no Caderno). Tocar num grifo abre `HighlightActionSheet` (trocar cor, abrir Caderno já apontado para ele, excluir).
- **Toast instantâneo pós-grifo**: ao soltar o dedo no PDF ou confirmar no Reflow, aparece toast não-bloqueante por `4.5s` com botões **"Escrever no caderno"** e **"Desfazer"** (`Undo`).
- **Salto com pulso visual**: ao clicar num grifo ou nota no Caderno, salta para a página exata e executa animação CSS `hl-pulse` (0.95s) no grifo alvo.

---

### 3.5. Modo Caderno Livre (Desenho/Escrita na Página) + Zoom Focal com 2 Dedos

#### Modelo de Dados (`BookDrawingStroke`)
```ts
export type DrawingTool = 'pen' | 'marker' | 'eraser';
export type DrawingColor = 'ink' | 'indigo' | 'rose' | 'emerald' | 'amber';
export type DrawingWidthPreset = 'thin' | 'medium' | 'thick';

export interface BookDrawingStroke {
  id: string;
  bookId: string;
  page: number;                 // 1-based
  sourceMode: 'pdf' | 'reflow'; // Mantém alinhamento perfeito separado por layout
  tool: 'pen' | 'marker';
  color: DrawingColor;
  width: number;                // Calibrado para largura de referência de 360px
  points: Array<[number, number]>; // Coordenadas normalizadas [0..1] arredondadas em 4 casas
  createdAt: string;
}
```

#### Calibração Visual, Geometria e Borracha (`drawing-geometry.ts`)
- **Paleta adaptativa por tema de leitura**:
  - `ink`: `#18181b` (Original), `#3b2d1f` (Sépia), `#f4f4f5` (Escuro — vira giz branco automaticamente!).
  - `indigo`: `#4f46e5` / `#4338ca` / `#818cf8`
  - `rose`: `#e11d48` / `#be123c` / `#fb7185`
  - `emerald`: `#059669` / `#047857` / `#34d399`
  - `amber`: `#d97706` / `#b45309` / `#fbbf24`
- **Opacidade e espessuras base (ref. 360px)**:
  - **Caneta (`pen`)**: opacidade `0.96`; espessuras `thin: 2.0`, `medium: 3.5`, `thick: 6.0`.
  - **Marca-texto livre (`marker`)**: opacidade `0.34`; espessuras `thin: 11`, `medium: 17`, `thick: 24`.
  - Escala proporcional no render: `lineWidth = baseWidth * clamp(canvasWidth / 360, 0.65, 2.5)`.
- **Decimação e suavização**:
  - `decimateNormalizedPoints`: descarta micro-ruídos menores que `minDistance = 0.0022`, limita a `900` pontos por traço e arredonda em 4 casas decimais (~65% menos JSON).
  - Curvas **Bézier quadráticas por ponto médio** (`quadraticCurveTo(cx, cy, (cx+nx)/2, (cy+ny)/2)` no Canvas PDF; `Q cx cy midX midY` no SVG Reflow). Toque de 1 único ponto desenha um ponto redondo nítido (acentos, pingos no "i", pontuação).
- **Borracha por traço (`findStrokesHitByEraser`)**:
  - Usa teste rápido de bounding-box + distância euclidiana ponto-a-segmento corrigida pela razão de aspecto (`aspectRatio = height / width`).
  - Ao deslizar o dedo/cursor no modo Borracha, oculta em tempo real os traços atingidos e confirma a remoção ao soltar.

#### Regra Crítica: 1 Dedo Escreve · 2 Dedos Dão Zoom Focal + Pan (Sem Pontos Perdidos!)
- **Guarda anti-ponto-perdido**: quando o 2º dedo toca a tela durante o modo desenho:
  - Se um traço de 1 dedo começou há **`< 200 ms`** ou tem **`< 14` pontos**, o traço provisório é **descartado e apagado imediatamente** (zero pontos/riscos acidentais ao fazer pinça!).
  - Se o traço já era longo e intencional (`>= 200 ms` e `>= 14` pontos), ele é salvo antes de entrar no zoom.
  - Flag `multiTouch` permanece ativa até **todos os dedos saírem da tela (`touches.length === 0`)**, evitando risco acidental ao levantar um dedo milissegundos antes do outro.
- **Matemática exata do Zoom Focal (`1.0×`–`4.0×` no PDF, `1.0×`–`2.8×` no Reflow)**:
  - Transformação GPU centrada em `(cx, cy)`: `translate3d(panX, panY, 0) scale(s)`.
  - Ao atualizar pinça de `(s0, pan0, focal0)` para `(s1, focal1)`:
    ```ts
    const ratio = s1 / s0;
    const nextPanX = (focal1.x - cx) - (focal0.x - cx - pan0.x) * ratio;
    const nextPanY = (focal1.y - cy) - (focal0.y - cy - pan0.y) * ratio;
    ```
  - **Mapeamento inverso para escrever com precisão sob zoom + scroll**:
    ```ts
    const lx = cx + (screenX - cx - panX) / scale;
    const ly = cy + (screenY - cy - panY) / scale;
    const normX = clamp01((lx - contentLeft) / contentWidth);
    const normY = clamp01((ly + scrollY) / contentHeight);
    ```
  - No modo Reflow com `drawMode === true` e `scale <= 1.02`, arrastar verticalmente com **2 dedos** rola a página!
  - No modo normal (`!drawMode && scale > 1.03`), 1 dedo arrasta (pan) a página com zoom e duplo-toque restaura para `100%`.
  - **Adaptação para Desktop Electron**: no modo desenho, clique esquerdo / caneta (`pointerType === 'pen'`) escreve; `Ctrl + Scroll` / gesto pinch do trackpad faz zoom focal; `Espaço + Arraste` ou botão do meio faz pan; scroll normal rola quando `scale === 1`.
- **Dock de Desenho (`DrawingToolbar`)**:
  - Substitui a barra de leitura inferior enquanto ativo, escondendo o header para tela cheia tipo caderno.
  - **Linha 1**: seletor compacto de páginas `[<  12/240  >]` (permite anotar várias páginas seguidas sem sair do modo desenho), dica contextual (*"1 dedo escreve · 2 dedos dão zoom"* / *"Deslize sobre os traços para apagar"*) ou botão interativo **`145% ↺`** para restaurar zoom a `100%` quando com zoom ativo, e botão **`Concluir`**.
  - **Linha 2**: seletor segmentado **Caneta | Marca | Borracha** + **Desfazer** (`Undo`, pilha de até 40 ações por página), **Refazer** (`Redo`), **Limpar página** (reversível com 1 clique em Desfazer!).
  - **Linha 3**: 5 bolinhas de cor + separador + 3 bolinhas proporcionais de espessura (`thin / medium / thick`).
- **Persistência e Performance**:
  - Salvo por livro em `drawings/<safeBookId>.json` com debounce de `220ms` e cache LRU de até 3 livros em RAM. Excluído automaticamente ao apagar o livro.
  - No PDF, os traços viram juntos na animação 3D (`#ink-canvas` + `#under-ink-canvas`). No Reflow, `SavedStrokesLayer` é memorizado separadamente do `liveStroke` para não recalcular paths antigos enquanto você escreve.

---

### 3.6. Interface do Leitor, Auto-Hide no Modo Foco e Layout Responsivo
1. **Header Minimalista (`ReaderControls` — topo)**:
   - Contém **somente**: botão **Voltar**, **Título do livro + subtítulo do capítulo atual** e o botão **Ouvir áudio** (`Headphones` animado, destacado quando há sessão ativa).
2. **Dock Inferior Flutuante (`ReaderControls` — base)**:
   - Cartão flutuante arredondado (`maxWidth: 460px`, centralizado, `boxShadow` suave sem `elevation` duplo para fade linear sem bugs).
   - Linha superior: `Página X de Y` (esquerda) e `Z%` (direita).
   - Linha do meio: `[<]` + `PageSlider` (arraste contínuo com pré-visualização imediata e commit ao soltar) + `[>]`.
   - Linha inferior com **apenas 3 botões principais**:
     1. **`Capítulos`** (abre o Sumário hierárquico)
     2. **`Estudar`** (inicia o Modo Estudante diretamente no capítulo atual)
     3. **`Opções`** (abre o popup flutuante ascendente; exibe pontinho discreto se a página tem notas, marcadores ou desenhos)
3. **Popup Flutuante Ascendente (`ReaderToolsPopup`)**:
   - Sobe suavemente logo acima do dock inferior com scrim de fundo clicável para fechar:
     - **Cartão em destaque (largura total)**: **Escrever na página** (com contador de traços da página atual).
     - **Grade 2×2 sempre simétrica**: **Grifar texto**, **Caderno** (com contador de notas + grifos), **Aparência** e **Marcadores** (com estado salvo).
     - **Seletor segmentado** `PDF Original | Texto Fluido` (quando o livro possui PDF binário).
     - **Toggle rápido** `Anotações à mão visíveis / ocultas` (olho aberto/fechado — exibido quando existem desenhos no livro, oculta sem apagar).
4. **Modo Foco Automático (Auto-Hide)**:
   - Timer de **`4000 ms`** de inatividade esconde suavemente header, status bar e dock inferior enquanto o usuário lê.
   - **Continua funcionando** mesmo quando o audiolivro está rodando no `AudiobookMiniBar` (o mini-player desliza suavemente para a margem inferior junto com o dock!).
   - **Pausa automaticamente** se estiver aberto: modo desenho, modo grifo, popup de opções, slider sendo arrastado ou qualquer modal/sheet. Qualquer interação reinicia o contador de 4s; tocar na página alterna controles.
5. **Empilhamento Responsivo (`AudiobookMiniBar` e Toasts)**:
   - Mede em tempo real via `onLayout` a altura exata do dock inferior ativo (barra de leitura, `DrawingToolbar` ou dock de grifo).
   - `AudiobookMiniBar` anima seu deslocamento vertical em sincronia (`210ms` cubic-out) para ficar sempre `8px` acima da barra ativa (ou encostado com margem segura no modo foco), e **recolhe-se automaticamente** enquanto `ReaderToolsPopup` está aberto para jamais haver colisão.
   - Toasts de grifo posicionam-se automaticamente `66px` acima do `AudiobookMiniBar` quando ele está visível.

---

### 3.7. Audiolivro Offline Neural (Sherpa-ONNX + Supertonic 3)
1. **Download Sob Demanda (0 MB no instalador base)**:
   - Repositório oficial: `csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11` (7 arquivos diretos, sem descompactação `.tar.bz2`, total exato `145.295.768 bytes ≈ 138.6 MB`):
     `tts.json`, `unicode_indexer.bin`, `voice.bin`, `duration_predictor.int8.onnx`, `vocoder.int8.onnx`, `text_encoder.int8.onnx`, `vector_estimator.int8.onnx`.
   - Permite cancelar download, monitorar progresso arquivo-a-arquivo/bytes e excluir o modelo para liberar espaço.
2. **Calibração de Velocidade, Qualidade e Vozes**:
   - **Velocidade base `1.15×`**: a opção `1.0×` da UI sintetiza nativamente em `1.15×` sem distorção de time-stretching; presets `[0.8×, 1.0×, 1.25×, 1.5×, 1.75×, 2.0×]` escalam proporcionalmente (`speed * 1.15`).
   - **Qualidade de síntese**: inicia em **Modo Rápido (`5 steps`)** para trocas sem engasgos, com opção de **Alta Qualidade (`8 steps`)**.
   - **4 Vozes curadas por idioma** (`SUPERTONIC_VOICES_BY_LANG`): ao trocar o idioma (`Auto`, `PT-BR`, `EN`, `ES`, `FR`, `KO`), exibe as 4 melhores vozes para aquele idioma (ex. PT-BR: `Clara F5 [recomendada]`, `Rafael M5`, `Sofia F1`, `Lucas M2`).
3. **Extração e Pré-processamento Inteligente de Texto (`audiobook-text.ts`)**:
   - Funciona mesmo com o livro aberto em **Modo PDF**: extrai texto direto do `pdfDoc` já aberto (~15–40 ms) sem precisar trocar para Modo Texto!
   - `isPlaceholderBookPage`: impede narrar textos internos como `"Página 12 de 489 — Título"` e pula automaticamente até 3 páginas em branco/capa durante leitura contínua.
   - Aplica `repairSplitDropCapsInText` + `normalizeBrazilianPortugueseForTts` (expande `R$ 120,50` -> `"120 reais e 50 centavos"`, `%` -> `"por cento"`, `km/h`, `Sr./Sra./Dr./Dra./Prof./Cap./Pág./Vol./Nº/Obs./Ex./etc.`).
   - Divide em **trechos (chunks)** respeitando abreviações (`Dr.`, `Sr.`, `etc.`) para baixa latência no 1º áudio e trocas rápidas.
4. **Pipeline de Reprodução sem Engasgos e Preload Estrito de +1 Página**:
   - Pré-sintetiza os próximos trechos da página atual em fila ordenada enquanto o trecho atual toca.
   - Assim que termina de sintetizar os trechos da página atual, inicia preload **estritamente da próxima página (`currentPage + 1`) e nunca `currentPage + 2`** (protege RAM, disco e CPU).
   - Ao terminar a página atual com `autoAdvancePages` ligado, promove o buffer pronto de `page + 1` com gap ~0 ms e aciona a **virada visual 3D sincronizada** no leitor!
   - Trocar de trecho/pausa/fechar: interrompe o áudio imediatamente, invalida tokens de geração antigos (impedindo que um trecho antigo volte a tocar depois de pausado!), bloqueia cliques concorrentes durante síntese crítica e exibe loading no botão Play tanto no sheet quanto no `AudiobookMiniBar`.
   - **Recursos extras do Player**: Sleep Timer (`Desligado`, `Fim da página`, `5`, `15`, `30`, `60 min`), controles de mídia no SO/notificação com **capa do livro**, título (`Página X · Trecho Y/Z`) e descrição (capítulo).

---

### 3.8. Sumário Hierárquico v3, Caderno, Marcadores e Aparência
1. **Sumário Hierárquico v3 (`study-chapters.ts` + `chapter-tree.ts` + `ChaptersSheet`)**:
   - Pipeline de 7 etapas para resolver PDF Outlines multinível (até profundidade 4, tratando `pageRef = 0`, destinos nomeados, normalização de níveis e desembrulho de raiz única) + detector textual de capítulos decimais (`1.1`, `1.2.1`) que rejeita números em prosa (`"1.500 reais"`) + fallback em blocos de 10 páginas (`FALLBACK_BLOCK_SIZE = 10`).
   - Assinatura determinística `v3:<totalPages>#<hash>` para cache.
   - Interface virtualizada (`O(N)` flattening) com expand/collapse individual ou global, guias verticais de árvore, **busca inteligente insensível a acentos** por título ou número de página (revelando ancestrais automaticamente) e botão direto de **Estudar capítulo** em cada linha.
2. **Caderno de Anotações (`NotebookSheet`)**:
   - Unifica **Grifos** e **Notas Pessoais** do livro (com editor isolado memorizado para digitação em 120 FPS sem re-renderizar a lista).
   - Cada nota pode apontar via `highlightId` para um grifo específico (`#1`, `#2`...), exibir filtro por cor/busca, criar/editar/excluir notas e saltar direto para a página do grifo com pulso visual.
3. **Marcadores (`BookmarksModal`)**:
   - 4 cores semânticas (`amber: Destaque`, `emerald: Ideia-chave`, `indigo: Revisar`, `rose: Importante`), rótulo automático `Página X` e nota opcional; listagem por livro e também global na Biblioteca.
4. **Aparência & Leitura (`TypographySheet`)**:
   - Troca de modo `PDF Original / Texto Fluido`, tema de leitura independente (`Original / Sépia / Escuro`), zoom base do PDF (`80%–200%` com reset `100%`) no modo PDF, e tamanho da fonte + espaçamento entre linhas no modo Reflow.

---

## 4. Demais Funcionalidades do App (Visão Completa)

### 4.1. Biblioteca (`LibraryScreen`)
- Importação de PDFs (seletor de arquivos e abertura/compartilhamento externo com detecção de duplicatas por nome + tamanho).
- Extração automática de capa (página 1), título/autor (UTF-16BE BOM) e contagem real de páginas.
- **Métricas precisas de status (`book-status.ts`)**: `Não lido` (`0%`, `0` págs antes de abrir), `Lendo`, `Concluído` (`100%`) + autocura de metadados inconsistentes.
- Card **Continuar lendo**, busca por título/autor/tag, filtros de status (`Todos`, `Lendo`, `Não lidos`, `Concluídos`), **Tags coloridas** (8 cores personalizáveis, CRUD completo, filtro rápido), **Sequência de leitura (Streak)** diário (`currentStreak`, `longestStreak`, meta diária), tempo ativo de leitura contabilizado apenas com janela em foco, e menu de opções do livro (abrir, ouvir audiolivro direto, caderno, tags, marcadores, excluir livro limpando PDF, capa, páginas, desenhos, grifos, notas e marcadores).

### 4.2. Modo Estudante & Quizzes (`StudyScreen`, `quiz-generator.ts`, `quiz-ai.ts`, `chapter-cropper.ts`)
- **Recorte Estrito de Capítulo (`chapter-cropper.ts`)**: em páginas compartilhadas onde um capítulo termina e o próximo começa, recorta exatamente o texto do capítulo selecionado usando 4 níveis de correspondência (exata, regex multilinha, 3 palavras-chave, numeração), descartando texto anterior e posterior.
- **Motor Offline v4 (`quiz-generator.ts`)**: geração determinística com PRNG `Mulberry32` (seed rastreável para gerar novos desafios sobre o mesmo capítulo), questões de **Lacuna Conceitual (Cloze)** e **Compreensão**, 4 alternativas + explicação.
- **Motor IA (`quiz-ai.ts`)**: suporte a **Gemini**, **OpenAI**, **Groq** e **Ollama (local)** com recorte limitado a `12.000` caracteres, JSON estrito validado, migração automática de modelos descontinuados, configuração correta de `thinkingConfig` no Gemini, filtragem de partes de pensamento (`thought`), auto-discovery de modelos ativos em caso de 404 e tratamento robusto de timeout/rede.
- **Evolução & Histórico**: estatísticas de precisão média, melhor nota, capítulos dominados (`>= 80%`), tendência recente e revisão detalhada questão a questão com botão "Reler capítulo".

### 4.3. Ajustes, Persistência e Internacionalização
- **6 idiomas com 100% de paridade de chaves e placeholders**: Português (`pt`), Inglês (`en`), Espanhol (`es`), Francês (`fr`), Hindi (`hi`) e Chinês (`zh`), com detecção automática de idioma na 1ª abertura e troca instantânea sem reiniciar.
- **Ajustes (`SettingsScreen`)**: idioma, tema do app separado do tema de leitura, gerenciamento de provedor/modelo/chave de IA (armazenada com criptografia segura), gerenciamento do modelo offline de audiolivro (status/tamanho/download/exclusão).

---

## 5. Checklist de Replicação Rápida no Electron + React

> [!TIP]
> Ao instruir a outra IA no projeto Electron + React, peça para ela **primeiro auditar o que já existe** e depois implementar em blocos independentes apenas o que faltar, na seguinte ordem:
> 1. **Temas desacoplados + filtros CSS do PDF** (`original` / `sepia` / `dark` com `mix-blend-mode`).
> 2. **Animação 3D de virada de página** (camadas `#under-layer` + `#front-clip/#front-face` counter-translate + 5 camadas ópticas + suporte a setas/arraste/reduced-motion).
> 3. **Grifos word-snapped sem sobreposição e sem piscar** (mapa por página + `#under-hl-layer` + numeração `#1, #2` + vinculação ao Caderno).
> 4. **Modo Caderno (desenho livre Bézier + borracha por traço + Undo/Redo + persistência em `drawings/<bookId>.json` + zoom focal)** com `PointerEvents` e guarda anti-ponto-perdido.
> 5. **Modo Texto Fluido (Reflow)** com `repairSplitDropCapsInText` + reconstrução de parágrafos.
> 6. **Header minimalista + Dock flutuante com 3 botões principais (`Capítulos`, `Estudar`, `Opções`) + Setas/Slider + Popup flutuante ascendente + Auto-hide de 4s**.
> 7. **Audiolivro Offline Supertonic 3** (download sob demanda, `1.15×` base, normalização PT-BR, preload de +1 página, mini-player responsivo sem colisão).
> 8. **Sumário Hierárquico v3 + Recorte Estrito de Capítulo + Quizzes (Offline v4 / IA)**.
