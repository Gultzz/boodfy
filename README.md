<div align="center">

# 📖 Boodfy

### O leitor e ambiente de estudos definitivo para quem leva livros e PDFs a sério.

**100% Offline · Sem Rastreamento · Nativo em Rust (Tauri v2)**

[![Release](https://img.shields.io/github/v/release/Gultzz/boodfy?color=6366f1&style=for-the-badge)](https://github.com/Gultzz/boodfy/releases)
[![Platform](https://img.shields.io/badge/Plataformas-Windows%20%7C%20macOS%20%7C%20Linux-0f172a?style=for-the-badge)](#download)
[![Rust + Tauri](https://img.shields.io/badge/Core-Rust%20%2B%20Tauri%20v2-ea580c?style=for-the-badge)](#%EF%B8%8F-tecnologias-utilizadas)
[![License](https://img.shields.io/badge/Licen%C3%A7a-MIT-10b981?style=for-the-badge)](LICENSE)
[![Offline First](https://img.shields.io/badge/Privacidade-100%25%20Offline-blueviolet?style=for-the-badge)](#%EF%B8%8F-privacidade-em-primeiro-lugar)

<p align="center">
  O Boodfy transforma qualquer livro ou apostila em PDF em uma estação completa de leitura, audiolivro neural offline e estudos ativos — agora reescrito em <strong>Rust + Tauri v2</strong> para iniciar mais rápido e consumir muito menos memória.
</p>

[Download Grátis](#download) • [Audiolivro Offline](#-audiolivro-offline) • [Funcionalidades](#-funcionalidades) • [Modo Estudante](#-modo-estudante) • [Desenvolvimento](#-desenvolvimento-local)

</div>

---

## ⚡ Por que o Boodfy é diferente?

- 🦀 **Backend Nativo em Rust (Tauri v2)**: Instalador enxuto, abertura instantânea, streaming de PDFs por blocos de 256 KB e consumo mínimo de RAM mesmo em livros de 500 MB+.
- 🔒 **Privacidade 100% Local**: Sem conta, sem login e sem telemetria. Seus livros, anotações, desenhos e progresso ficam apenas no seu computador.
- 🎯 **Continuidade Sem Fricção**: Cartão *"Continuar lendo"* e atalhos na Área de Trabalho abrem exatamente na página onde você parou.

---

## 🎧 Audiolivro Offline

- **Narração 100% sem internet** com motor neural **Sherpa-ONNX + Supertonic 3 Int8** integrado em processo via FFI nativo em Rust (com fallback para voz do sistema antes do download).
- **Entonação expressiva automática**: adapta ritmo, pausas e presença vocal para perguntas, suspense, susto, humor, tristeza e diálogos, com pós-processamento DSP em Rust.
- **Múltiplas vozes e idiomas** com detecção automática do idioma do livro (PT-BR, English, Español, Français, 한국어).
- **Velocidade instantânea (0,8× a 2×)** sem precisar regerar áudio, **virada automática de página**, **timer para dormir** (fim da página ou 5, 15, 30, 60 min) e **mini-player flutuante**.

---

## ✨ Funcionalidades

### 📚 Biblioteca e Organização
- **Atalhos de livros na Área de Trabalho** com ícone 256×256 gerado a partir da capa real do livro e abertura direta na última página lida.
- **Importação de PDFs** por seletor de arquivos, **arrastar e soltar** (arquivos ou pastas) e **sincronização automática de pasta monitorada**.
- **Busca rápida** por título, autor ou etiqueta (tag), **filtros por status** (Todos, Lendo, Não lidos, Concluídos, Recentes), **tags coloridas**, **grade ou lista**, **sequência de leitura (ofensiva)**, **relocalizar PDF** e **menu rápido completo**.

### 📑 Leitura, Marcações e Desenho
- **Modo PDF original** com animação 3D de virada de página e **Modo Texto Fluido** com controle de fonte e espaçamento.
- **Zoom suave**, **modo foco sem distrações**, **tela sempre ativa**, **sumário hierárquico**, **miniaturas** e **tema das páginas independente do tema do aplicativo**.
- **Marca-texto em 4 cores** (Destaque, Ideia-chave, Revisar, Importante), **desenho livre sobre as páginas** (caneta, marca-texto, borracha, desfazer/refazer, mover tela e ocultar desenhos), **caderno de anotações** ligado aos trechos exatos e **marcadores coloridos**.

### 🎓 Modo Estudante
- **Quizzes por capítulo específico**, funcionando **100% offline** ou com **IA opcional** (Google Gemini, OpenAI, Groq, OpenRouter ou Ollama local).
- **Correção imediata com explicação**, **revisão completa**, **histórico de quizzes** e **painel de desempenho** (precisão média, capítulos dominados e tentativas).
- Chaves de API protegidas localmente com criptografia nativa do sistema (DPAPI no Windows).

### 🎨 Personalização
- **6 idiomas** com troca instantânea (Português, Inglês, Espanhol, Chinês, Hindi e Francês).
- **3 temas visuais** (Escuro AMOLED, Claro e Sépia) com prévia visual e opção de seguir o sistema.

---

## 🚀 Download

Baixe a versão mais recente na aba de [Releases](https://github.com/Gultzz/boodfy/releases):

- **Windows**: `Boodfy_*_x64-setup.exe` (NSIS) ou `.msi`
- **macOS**: `Boodfy_*.dmg`
- **Linux**: `Boodfy_*.AppImage`, `.deb` ou `.rpm`

---

## 🛠️ Tecnologias Utilizadas

- **Core Nativo**: [Rust](https://www.rust-lang.org/) + [Tauri v2](https://v2.tauri.app/)
- **Audiolivro Neural**: [Sherpa-ONNX C-API](https://github.com/k2-fsa/sherpa-onnx) + Supertonic 3 Int8 + DSP WAV em Rust
- **Frontend**: [React 18](https://react.dev/) + [TypeScript](https://www.typescriptlang.org/) + [Vite](https://vitejs.dev/)
- **Renderização PDF**: [PDF.js](https://mozilla.github.io/pdf.js/) com streaming sob demanda em blocos de 256 KB
- **Estado**: [Zustand](https://github.com/pmndrs/zustand)

---

## 💻 Desenvolvimento Local

Pré-requisitos: **Node.js 20+** e **Rust (`rustup` / `cargo`)** (+ Build Tools C++ no Windows).

```bash
# 1. Clone o repositório
git clone https://github.com/Gultzz/boodfy.git
cd boodfy

# 2. Instale as dependências
npm install

# 3. Inicie em modo de desenvolvimento (baixa automaticamente o runtime Sherpa-ONNX da sua plataforma)
npm run tauri:dev

# 4. Validar tipos, lint e testes (frontend + Rust)
npm run check-all
cargo test --manifest-path src-tauri/Cargo.toml

# 5. Compilar o instalador de produção
npm run tauri:build
```

### Publicando uma nova Release no GitHub

```bash
# Atualiza a versão sincronizada em package.json, tauri.conf.json e Cargo.toml
npm run version:set -- 2.0.0
git add package.json src-tauri/tauri.conf.json src-tauri/Cargo.toml src-tauri/Cargo.lock
git commit -m "chore(release): bump version to v2.0.0"
git tag v2.0.0
git push origin master --tags
```

O workflow [release.yml](.github/workflows/release.yml) gera e publica automaticamente os instaladores para **Windows, macOS e Linux** na aba Releases.

---

## 🛡️ Privacidade em Primeiro Lugar

1. **Nenhum livro seu é enviado para servidores externos.**
2. Todas as capas, anotações, desenhos, histórico e atalhos ficam somente no diretório de dados local do seu sistema.
3. O audiolivro neural e o gerador offline de quizzes funcionam 100% sem internet; se optar por IA local (Ollama), até a IA roda apenas no seu computador.

---

## 📄 Licença

Distribuído sob a licença **MIT**. Veja [`LICENSE`](LICENSE) para mais detalhes.
