# Laboratório Interativo 3D · Educação & Engenharia

Aplicação web completa de **exploração, desmontagem e montagem 3D** controlada por **gestos da mão** (MediaPipe `HandLandmarker`), **rato/ecrã tátil** ou **teclado**, construída com **Vite + TypeScript + Three.js (`GLTFLoader`, `DRACOLoader`, `RoomEnvironment`)**.

## Funcionalidades Principais

- **Navegação por Gestos da Mão (2 mãos, ~28 FPS desacoplado dos 60 FPS do 3D)**
  - **1 dedo (apontar):** move o cursor filtrado (*One Euro Filter 2D*), com *hover* magnético e *dwell-to-click* (`700 ms` com tolerância de borda de `140 ms` e *cooldown* de `450 ms`).
  - **Pre-Pinch Anchor Lock (`pinchRatio < 0.50`):** trava a mira antes do clique para acertar em peças pequenas; durante o arrasto ativo o cursor segue suavemente o ponto médio da pinça.
  - **Pinça sobre peça:** agarra a peça individual e abre automaticamente o cartão educativo (bloqueando rotação e *swipe*).
  - **Pinça no vazio:** roda o modelo com *deadzone* e limite de velocidade (nunca mexe no zoom).
  - **Zoom com 2 mãos em pinça:** zoom simétrico, reversível e com limites rígidos (`4.4 .. 13.5`) + barra visual.
  - **Identidade persistente das mãos:** evita trocas de índice do MediaPipe quando 2 mãos se cruzam ou entram no ecrã.
  - **Tolerância de perda (`180 ms`):** pequenos borrões na câmara não deixam cair a peça a meio do ar.
  - **Painel de calibração (`⚙` / tecla `G`):** suavização (`Suave` / `Equilibrada` / `Rápida`), **área útil da câmara** (alcançar os cantos sem sair da webcam), velocidade de rotação, espelho e diagnóstico ao vivo (`FPS · ms · GPU/CPU · CDN/local`).
  - **Deslize horizontal com mão aberta (`1200 ms` cooldown):** troca entre modelos.
  - **Explosão pela mão (opcional em *Explorar*):** ativa explicitamente no botão dedicado, com filtro extra-suave (`minCutoff = 0.7`, `beta = 1.2`), bloqueada durante *swipes*, *hover* em UI e na **Montagem LEGO**.

- **3 Modelos 3D Procedurais com PBR (`<canvas>` offscreen)**
  1. **Motor Monocilíndrico (8 peças)** — cinemática real biela-manivela e ciclo de 4 tempos.
  2. **Molécula de Cafeína C₈H₁₀N₄O₂ (11 peças)** — cores CPK, ligações covalentes simples/duplas e orbitais π animados.
  3. **Célula Eucariótica em Corte (9 peças)** — membrana, núcleo, nucléolo, retículo rugoso, Golgi, mitocôndrias, lisossomas e centríolos.
- **Importação `.glb` / `.gltf`** via arrastar e largar ou botão **Importar GLB** (com `DRACOLoader` local em `public/draco/gltf/` e libertação explícita de texturas GPU).
- **Montagem LEGO**
  - Modo **Livre** por defeito (agarrar qualquer peça sem rodar a câmara) e **Passo a Passo**.
  - Projeção no plano de profundidade do encaixe alvo, halo de profundidade no chão, deteção híbrida (3D + ecrã), feixe luminoso de alinhamento, *spring overshoot*, partículas, som mecânico **"clack"**, **Dica** e **Encaixar Peça Atual**.
- **Fichas Educativas Automáticas + Narrador `pt-PT`** (`window.speechSynthesis`, cancelando falas anteriores).

## Atalhos de Teclado

| Tecla | Ação |
| --- | --- |
| `←` / `→` | Trocar modelo |
| `M` | Alternar Explorar / Montagem LEGO |
| `E` | Explodir / Montar (`0%` ↔ `100%`) |
| `Espaço` | Pausar / retomar animação |
| `C` | Ligar / desligar câmara |
| `G` | Abrir / fechar calibração de gestos |
| `V` | Ligar / desligar narrador `pt-PT` |
| `H` | Mostrar dica na Montagem LEGO |
| `+` / `-` / `R` | Zoom In / Zoom Out / Repor câmara |
| `Esc` | Fechar ficha / calibração |

## Desenvolvimento e Verificação

```powershell
npm install
npm run dev        # Servidor local (http://127.0.0.1:5173/)
npm run typecheck  # TypeScript (tsc --noEmit)
npm test           # Testes unitários (Vitest)
npm run build      # Build de produção para GitHub Pages (base: './')
```

## Deploy

O workflow [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) publica automaticamente em **GitHub Pages** a partir da branch `main` (basta ativar **Settings → Pages → Source: GitHub Actions**).
