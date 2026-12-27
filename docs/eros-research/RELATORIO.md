# Projeto EROS — investigação de arquitetura

## Resultado

**CONFIRMADA.** O EROS ULTRA experimental monta um latent AV mascarado no nó **51**, sem consumidor. O sampler **55** usa o latent do Ref2VA **43**. A LoRA Character Swap v1.5 **34** também fica fora do caminho de amostragem. O ControlNet **41** recebe o modelo do **33**, anterior à LoRA. Essas duas ligações são as primeiras variáveis a testar separadamente.

**CONFIRMADA.** O REPLAY usa áudio fonte no condicionamento e no mux por caminhos independentes. O SWAP exporta áudio decodificado do latent. O REBIRTH conecta a trilha fonte ao mux sem um caminho de condicionamento de áudio visível. A duração do arquivo, a preservação da trilha e a articulação da boca exigem medições distintas.

## Análise estática

Escopo recursivo em Downloads e nos diretórios workflows, workflows_runninghub e test_outputs do GhostLens. Downloads contém 140 grafos UI, 16 prompts API, 2 JSONs de outro formato e 2 inválidos (APPLE_SHARP_PLY_CLEAN.json e Best Minimax H3 skin realism workflow.json). Os três diretórios GhostLens contêm 70 grafos UI, 1 prompt API e 108 arquivos vazios. As contagens são por caminho. O analisador identifica cópias idênticas via SHA-256.

O inventário registra todos os nós, links, portas, propriedades, valores salvos, grupos, coordenadas, modos, flags e definições recursivas de subgraphs. Associações SetNode/GetNode aparecem separadamente como candidatas por nome. A associação espacial a grupos usa sobreposição. A classificação de nó fora de vista exige o retângulo do canvas em coordenadas do grafo. O zoom e o deslocamento em extra.ds do CORDEX não incluem as dimensões da janela. Modos e flags descrevem o export; o prompt compilado no host determina a execução.

### CORDEX ULTRA

- **CONFIRMADA.** 44 nós, 48 links, 1 grupo, 14 instâncias de subgraph e 14 definições de um nó cada. As definições contêm notas, bypass, carregamento de imagem, booleano e exportação auxiliar. Os nós **184, 189, 289–292, 346 e 366** estão colapsados. O **291** é um DuckQREncodeNode.
- **CONFIRMADA.** O RHHiddenNodes **366** declara 38 entradas. Há 37 ligações, e a porta de widget pwd fica sem conexão. A mesma saída de vídeo do **336** entra cinco vezes, seu áudio três vezes e a foto principal **137** quatro vezes. A roupa **221** alimenta três portas e tem controles booleanos próprios. Dos seis slots de saída, quatro são usados. O slot **0** é genérico e vai a **130.audio**, o **1** vai a **130.images**, e **3/4** alimentam saídas de imagem auxiliares.
- **CONFIRMADA.** A duração **132** segue para o **366** e para a expressão **346**, que arredonda à grade 17k+5 e fornece end_frame ao **336**. O carregador tem 24 fps configurados. O seletor de dimensões tem 1 MP salvo, e o exportador **130** usa 24 fps e trim_to_audio=false.
- **CONFIRMADA.** O metadado extra.akatz_character_swap declara base=ref2va e um commit de template. Os campos info e ref_info de **366** são strings opacas. **DESCONHECIDA.** Identidade e versão do modelo, LoRAs, sampler, steps, processamento de máscara, quantidade de ramos efetivamente executados e eventual segunda etapa de lip sync. A faixa que sai pelo slot **0** pode ter sido gerada, reconstruída ou apenas repassada. Nenhum payload opaco foi decodificado ou executado.

### Comparação dos exports EROS

Os caminhos e parâmetros abaixo são **CONFIRMADOS** pelo JSON. A execução e o efeito visual permanecem **DESCONHECIDOS** até teste controlado. Nomes de pesos indicam a dependência declarada, cuja identidade binária exige hash.

| Export | Caminho de imagem e amostragem | Áudio e saída |
| --- | --- | --- |
| REBIRTH | **20** recebe duas fotos e vídeo escalado. O SAM3 **5–10** termina em preview. O latent **20→21** não passa pela máscara, apesar do título do sampler. Ref2VA pruned INT8, turbo 4-step **0,75**, Character Swap v1.1 **1,25**, Euler/simple, 4 steps, CFG 1, denoise 1. | **26→23.audio**, trilha fonte. **20** não tem entrada de VAE de áudio nem referência de áudio ligada. |
| REPLAY, FULL e FAST | SAM3 **53→55→56→123** rastreia e recorta. **84/85→88** aplica máscara de vídeo. **91→111**, via getter **112**, chega ao sampler **21**. Guide **126** recebe o lote do crop **123**; **95** recompõe sobre o fundo. Raw2 INT8 e Character Swap v1.1 **1,0**. Euler/simple, **20/4/4** steps e força turbo **0/0,7/1**. | **125→103/104→86** codifica o áudio fonte. **89→87→91** aplica máscara zero e junta AV. **104→126** condiciona com áudio, e **125→42.audio** exporta a fonte. Saída 24 fps, trim_to_audio=false. |
| REMAKE T8 SAM3 | Mesma topologia de máscara e crop do REPLAY. Outro checkpoint Ref2VA INT8, Character Swap v1.5 **1**, turbo 8-step **1**, Combat V2 **0,7**, Motion Repair V2 **0,7**. Euler/simple, 8 steps, SigmaShift **6/3**. | Fonte no latent, guide e mux, com trim_to_audio=true no **42**. |
| REMAKE 1 e T8 GUIDE/v2/AUDIO | Família **136→301→125** com guia, er_sde e oito intervalos de sigmas no **147**. Enhancer **264** é uma dependência separada. O export AUDIO liga ao sampler o AV da fonte encodado no **312**. | Trilha fonte no mux **148**. O latent encodado no arquivo AUDIO não tem a máscara zero da família REPLAY. |
| SWAP TESTE e SWAP REF2VA | Parentes do REPLAY. TESTE usa referência de vídeo direta, sem guide, com Character Swap v1.5 **1,5**, turbo 4-step **0,75** e **8** steps. A variante REF2VA usa guide, v1.1 **1**, turbo **0** e **20** steps. | **8→42.audio** nos dois, via decoder do latent. Áudio decodificado pode ser reconstrução da fonte, já que o latent inicial parte de áudio fonte mascarado. |
| EROS ULTRA experimental | SAM3, DWPose, ControlNet **41**, DualClock **52** e composição **65**. Guide **44** em bypass e sem links. O branch **51** e a LoRA **34** ficam sem consumidores. O **43** fornece latent ao **52** e ao **55**. | **6→7–9** prepara a duração. **9→48** codifica áudio num branch sem consumidor; **9→66** envia a faixa preparada ao mux. |

### LABs e amostras existentes

**CONFIRMADA.** Foram localizados os MP4s LAB 02 e LAB 03. Não foi localizado um JSON com vínculo comprovado a essas duas gerações. Os MP4s não expõem tags workflow/prompt via ffprobe. Valores medidos com média de 24 fps e início de ambas as faixas em zero. Δ é o fim do áudio menos o fim do vídeo.

| MP4 | Resolução | Frames | Vídeo | Áudio | Δ fim |
| --- | --- | --- | --- | --- | --- |
| REBIRTH LAB 02 | 592×1056 | 175 | 7,291667 s | 7,290998 s | −0,669 ms |
| REBIRTH LAB 03 | 592×1056 | 165 | 6,875000 s | 7,037007 s | +162,007 ms |
| REBIRTH V1.1 | 592×1056 | 124 | 5,166667 s | 5,155011 s | −11,656 ms |
| PM H3 UltraSpeed | 768×1360 | 243 | 10,125000 s | 10,112000 s | −13,000 ms |
| rh_ultra3 test | 768×1360 | 124 | 5,166667 s | 5,152000 s | −14,667 ms |

**DESCONHECIDA.** A precisão da boca durante a fala nesses MP4s ainda não foi medida. A cauda de 162 ms é uma diferença de duração das faixas. A imagem cast_ultra_checkout_1781229936653.png não estabelece qual grafo gerou os vídeos.

## Implementação pública

- **CONFIRMADA.** MiniMaxH3ReferenceToVideo retorna condicionamento e latent AV, usando imagens, clipes e áudio opcionais. As referências são distinguíveis por tipo e ordem. MiniMaxH3AddGuide recebe um latent H3 AV e adiciona ao condicionamento positivo uma imagem, um clipe e/ou áudio ancorado no frame indicado. Lotes visuais podem agir como clipe, com limite na grade temporal 17k+5. O áudio guia é aparado ao intervalo disponível. O guide devolve condicionamento e o latent é ligado separadamente ao sampler. [Código nativo](https://github.com/Comfy-Org/ComfyUI/blob/master/comfy_extras/nodes_minimax_h3.py) · [Guia oficial](https://github.com/Comfy-Org/docs/blob/main/tutorials/video/minimax/minimax-h3-native.mdx)
- **CONFIRMADA.** O H3 amostra um latent conjunto. Os VAEs codificam e decodificam modalidades distintas. Referência sonora, guia de áudio e latent de áudio inicial mascarado são intervenções separadas. A máscara controla a área amostrada. A preservação efetiva do latent e da forma de onda deve ser checada no host. Usar a faixa fonte no mux evita o round-trip do VAE sonoro. [Código nativo](https://github.com/Comfy-Org/ComfyUI/blob/master/comfy_extras/nodes_minimax_h3.py) · [Pesos oficiais](https://huggingface.co/Comfy-Org/MiniMax-H3)
- **CONFIRMADA.** Character Swap v1.1 é uma LoRA pública para Ref2VA com exemplo usando AddGuide. Combat Base V2 é voltada a ação, e Motion Repair V2 a continuidade de movimento e recuperação de orientação. Não há evidência de que a dupla preserve identidade ou melhore lip sync nos clipes EROS. [Character Swap](https://huggingface.co/akatz-ai/MiniMax-H3-Character-Swap-LoRA) · [Exemplo de workflow](https://huggingface.co/Alissonerdx/Minimax-H3-ComfyUI/blob/main/docs/character-swap.md) · [Combat V2](https://huggingface.co/JOKER141/MiniMax-H3-Combat-Base-V2) · [Motion Repair V2](https://huggingface.co/JOKER141/MiniMax-H3-General-Motion-Continuity-Repair)
- **CONFIRMADA.** MaskVidExperiments fornece crop rastreado, conversão de máscara em espaço latent e recomposição. **HIPÓTESE.** Perda de rastreio, crop excessivamente pequeno e bordas da máscara explicam parte da troca incompleta e vazamentos de cabelo, tatuagem e roupa. Conferir máscara, crop e composição no mesmo frame. [MaskVidExperiments](https://github.com/drozbay/MaskVidExperiments)
- **DESCONHECIDA.** Não foi encontrada implementação pública do núcleo RHHiddenNodes específico deste export. A documentação do RunningHub descreve o export API e os campos nodeId/fieldName que permitem verificar as entradas de um workflow autorizado. [RunningHub](https://www.runninghub.cn/runninghub-api-doc-en/doc-8287464)

## Hipóteses e plano experimental

**HIPÓTESE.** Um guia audiovisual forte pode favorecer a pose e a articulação do vídeo fonte e preservar características da pessoa original. Uma foto que mostra um cenário distinto pode competir com o vídeo de referência. Quanto cada condição pesa depende do grafo e do clipe. O teste deve controlar a força do guide, o crop, a máscara e a trilha final antes de atribuir a mudança a uma LoRA ou ao prompt.

**HIPÓTESE.** Combinar LoRAs de identidade, turbo e movimento pode causar reinterpretação de expressão ou gesto. Mudar steps com turbo, trocar scheduler ou importar uma sequência de sigmas de outro sampler pode confundir a comparação. Testar uma combinação compatível como baseline e variar um fator por rodada.

**Protocolo.** Fixar origem temporal de frames, áudio, máscaras e pose. Normalizar para 24 fps constante preservando timestamps. Para 5/10/15 s, a janela entregue tem 120/240/360 frames e a grade da geração sobe para 124/243/362. Preparar o áudio de condicionamento com a mesma origem e cauda aparada ou preenchida com silêncio, sem retiming da fala. Aparar imagem e áudio à janela de entrega. Com fonte curta, limitar ao conteúdo utilizável e registrar o valor efetivo.

Usar clipes autorizados com fala clara, corpo inteiro e fundo diferente da foto, e oclusão ou movimento rápido. Incluir fonte VFR/30 fps e clipe mudo como controles. Separar cortes. Registrar hashes, seed, versões dos nós, resolução, pesos, tempo e consumo. Parear por seed e reproduzir um ganho em pelo menos três seeds e mais de um clipe.

| Ordem | Uma variável por par | Evidência |
| --- | --- | --- |
| 1 | No EROS ULTRA trocar apenas **43→55** por **51→55** | Confirmar compatibilidade das dimensões AV e o efeito do latent mascarado. Se o DualClock exigir o mesmo shape, validar **52** em rodada separada. |
| 2 | Trocar **33→41** por **34→41** com a força existente | Isolar efeito da LoRA de identidade hoje desconectada. |
| 3 | REPLAY com mux fonte vs. decoder no mesmo vídeo amostrado | Isolar diferença de trilha com imagem idêntica. |
| 4 | Áudio ligado vs. desligado no AddGuide do REPLAY | Medir efeito de condicionamento com o mesmo latent protegido, guia visual, seed e mux. |
| 5 | Máscara zero vs. livre no latent de áudio | Medir mudança de trilha no decode diagnóstico mantendo guide e mux fixos. |
| 6 | Primeiro frame vs. lote de crop no guide visual | Medir troca de identidade, pose e lip sync. |
| 7 | Ablações do REMAKE | Desligar Combat V2 e Motion Repair V2 em rodadas independentes. Variar versão/força de swap, turbo, steps, sampler e sigmas em pares distintos. |
| 8 | Alterar apenas margem de máscara ou política de recomposição | Medir retenção de fundo, vazamento de cabelo/roupa e bordas temporais. |

Avaliar o offset e a confiança do SyncNet por janelas com fala no início, meio e fim. Calibrar o sinal do offset com atraso conhecido e revisar visualmente consoantes com fechamento labial. Marcar janelas com baixa confiança como inconclusivas. Medir identidade facial em frames rastreados e revisar corpo, cabelo, roupa e tatuagens. Medir mudança fora da máscara e desvios temporais de pose. Usar ffprobe para separar diferenças de contêiner da avaliação fonética. [SyncNet](https://github.com/joonson/syncnet_python)

## Arquitetura independente proposta

1. Normalizar fonte para 24 fps, extrair o áudio uma vez e preparar duas janelas explícitas, a de trabalho H3 e a de entrega. Usar inicialmente foto de identidade já com a roupa desejada; testar foto de roupa independente após validar a base.
2. Rastrear a pessoa com SAM3, revisar a seleção e limpar/expandir a máscara para cobrir cabelo, vestuário e tatuagens. Preparar crop estável com MVEx e conservar fundo e timestamps para recomposição.
3. Começar com Ref2VA e Character Swap v1.1 públicos, com o REPLAY como referência topológica. Encode do crop e do áudio em AV, máscara de inpaint no vídeo e áudio protegido no baseline. Ligar o latent explicitamente ao sampler. Adicionar guide AV e comparar imagem única com lote, mantendo o positivo retornado ligado ao guider. Adicionar pose e adaptadores de movimento somente após medir a base. Se Raw2 não estiver disponível ou autorizado, medir novamente com o checkpoint oficial.
4. Decodificar o vídeo e recompor no fundo original com MVEx. Aparar para a janela de entrega e muxar a trilha fonte, com áudio decodificado opcional para diagnóstico. Validar sincronia e identidade antes de avaliar outra etapa de lip sync.
5. Conferir no RunningHub os nós, versões, pesos autorizados e VRAM. Usar prompt manual ou processamento instalado no host. Exportar UI/API e checar o latent, o modelo e as portas antes de renderizar um smoke test curto. A proposta não depende do nó privado, de enhancer em nuvem ou de API externa de geração. A execução no RunningHub permanece **DESCONHECIDA** até esse teste.

## Reprodução

A partir de GhostLens:

    python3 tools/eros_graph_analyzer.py --recursive "$HOME/Downloads" workflows workflows_runninghub test_outputs > /tmp/eros-all-inventory.json
    python3 tools/eros_graph_analyzer.py --compare "$HOME/Downloads/EROS-REPLAY.json" "$HOME/Downloads/EROS-SWAP-CHARACTER-SWAP-REF2VA.json" > /tmp/eros-replay-swap.json
    python3 tools/eros_media_probe.py "$HOME"/Downloads/EROS_REBIRTH*.mp4

O inventário é emitido mesmo se houver retorno 1 por JSON inválido. Arquivos vazios recebem classificação própria. Comparações por ID servem para variantes da mesma família. Para grafos independentes, usar tipos, portas e caminhos. O inventário preserva propriedades originais e deve ser tratado como arquivo local. Nenhum export original foi alterado e nenhum workflow novo foi criado.
