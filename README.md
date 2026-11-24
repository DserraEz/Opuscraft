# OpusCraft — Plataforma Inteligente de Criação de Cortes com IA

O **OpusCraft** é uma aplicação web full-stack desenvolvida para transformar vídeos longos em múltiplos cortes verticais, quadrados ou horizontais prontos para YouTube Shorts, TikTok e Instagram Reels, com transcrição em português, análise inteligente de conteúdo, legendas sincronizadas editáveis e exportação MP4 validada via FFmpeg/FFprobe.

---

## Arquitetura do Projeto

```text
├── server.ts                         # Servidor Express + Vite dev middleware + static prod
├── src/
│   ├── App.tsx                       # Orquestração de estado, polling e persistência em reload
│   ├── types/opuscraft.ts            # Tipos e formatadores do frontend
│   ├── services/apiClient.ts         # Cliente HTTP, upload com progresso e downloads verificados
│   ├── components/
│   │   ├── Header.tsx                # Navegação principal em 3 zonas
│   │   ├── HomeView.tsx              # Página inicial e projetos salvos no servidor
│   │   ├── ImportView.tsx            # Upload (MP4/MOV/WebM/MKV) + Link + Configurações
│   │   ├── ProcessingView.tsx        # Acompanhamento das 9 etapas em tempo real
│   │   ├── ResultsView.tsx           # Painel de cortes com pré-visualização e downloads
│   │   ├── EditorView.tsx            # Editor interativo (timeline, trim, enquadramento, legendas)
│   │   ├── ExportView.tsx            # Central de exportação, verificação MP4 e pacote ZIP
│   │   └── SubtitleOverlay.tsx       # Renderização visual ao vivo das legendas no player
│   └── server/
│       ├── types.ts                  # Modelos de dados do backend
│       ├── routes/api.ts             # Rotas REST (/api/jobs, /stream, /download, /export-zip)
│       └── services/
│           ├── aiService.ts          # Transcrição (gemini-3.5-transcribe) e cortes (gemini-4-hydrogen)
│           ├── ffmpegService.ts      # Probe, validação MP4/moov, ASS subtitles e render H.264/AAC
│           ├── exportService.ts      # Streaming HTTP 206 Range, downloads validados e ZIP
│           ├── fileManager.ts        # Persistência atômica em disco e verificação de espaço
│           ├── jobManager.ts         # Fila assíncrona das 9 etapas e re-renderização
│           └── linkService.ts        # Validação de URL e download direto autorizado
└── scripts/
    └── verify_e2e.ts                 # Suíte de testes reais ponta a ponta (FFprobe/FFmpeg/ZIP)
```

---

## Decisões Técnicas e Confiabilidade da Exportação

Para evitar falhas clássicas de exportação MP4 (`moov atom not found`, `Failed to fetch`, vídeos sem som ou sem pré-visualização):

1. **Renderização atômica no backend (FFmpeg)**: Cada corte é gravado primeiro em um arquivo temporário (`clip_N.rendering.mp4`) utilizando `libx264` (`-pix_fmt yuv420p`, dimensões pares), áudio `aac` (`44100 Hz`, estéreo), `-avoid_negative_ts make_zero` e `-movflags +faststart` (que posiciona o `moov atom` no início do arquivo para reprodução imediata).
2. **Validação obrigatória com FFprobe/FFmpeg**: Antes de liberar qualquer arquivo para o usuário, o servidor executa `ffprobe` e uma varredura de demux (`ffmpeg -v error -i ... -c copy -f null -`) para confirmar que o container MP4, vídeo H.264, áudio AAC e metadados estão íntegros. Só então o arquivo é renomeado atomicamente.
3. **Streaming HTTP `206 Partial Content` (Range)**: Os endpoints de pré-visualização (`/stream`) implementam `Accept-Ranges: bytes`, permitindo avançar/retroceder no player HTML5 no desktop e em dispositivos móveis.
4. **Processamento assíncrono com persistência em disco**: O upload retorna o `jobId` imediatamente (`202 Accepted`), enquanto o pipeline de 9 etapas roda em segundo plano e grava o estado em `storage/jobs/<jobId>/job.json`. Se o usuário recarregar a página, os cortes e downloads continuam disponíveis.
5. **Downloads verificados**: Tanto o download individual em MP4 quanto a exportação em lote (`.zip` via `archiver` + `resumo_cortes.txt`) verificam a integridade dos arquivos antes de iniciar a transferência.

---

## Pré-requisitos

- **Node.js** `>= 22.0.0`
- **FFmpeg** e **FFprobe** instalados no sistema (`ffmpeg -version` e `ffprobe -version` disponíveis no `PATH`)
- Chave válida da API Gemini (`GEMINI_API_KEY`)

---

## Instalação e Execução Local

1. **Instale as dependências:**
   ```bash
   npm install
   ```

2. **Configure as variáveis de ambiente:**
   Copie `.env.example` para `.env` e preencha sua chave:
   ```bash
   cp .env.example .env
   ```
   Edite `.env`:
   ```env
   GEMINI_API_KEY="sua-chave-gemini-aqui"
   PORT=3000
   ```

3. **Execute em modo de desenvolvimento:**
   ```bash
   npm run dev
   ```
   Acesse `http://localhost:3000`.

4. **Build e execução em produção:**
   ```bash
   npm run build
   NODE_ENV=production npm start
   ```

---

## Executando os Testes Reais Ponta a Ponta

Com o servidor em execução na porta `3000`, execute:
```bash
npx tsx scripts/verify_e2e.ts
```
O script gera um vídeo MP4 real de teste, envia via upload, acompanha todas as 9 etapas, aplica legendas no editor, testa o streaming HTTP `206 Range`, verifica `moov atom` + `ffprobe` + decodificação A/V de cada MP4 baixado, valida o pacote ZIP com `unzip -t` e testa simulação de falhas.
