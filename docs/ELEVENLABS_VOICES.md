# Eros Voice — ElevenLabs

Integração server-side em `lib/elevenlabs.js`. A chave fica só no servidor
(`ELEVENLABS_API_KEY`). O navegador recebe apenas as vozes e o áudio final.

## O que está implementado

- Listagem das vozes da conta (`GET /v1/voices`).
- Modelos disponíveis (`GET /v1/models`), filtrados por TTS e Voice Changer.
- Texto para voz (`POST /v1/text-to-speech/{voice_id}`), saída MP3 44.1 kHz.
- Áudio para voz (`POST /v1/voice-changer/{voice_id}`; fallback para
  `/v1/speech-to-speech/{voice_id}`), multipart.
- Clonagem instantânea (`POST /v1/voices/add`), 1 a 3 amostras.
- Exclusão de voz (`DELETE /v1/voices/{voice_id}`), restrita a admin.
- Uso do plano (`GET /v1/user`): caracteres, limite, vozes usadas/limite,
  PVC usadas/limite e data de renovação.
- Custo estimado do ciclo no hub de providers (preço do plano × uso).
- Log em `ghost_generations` com `provider = elevenlabs`, caracteres/segundos,
  créditos cobrados e custo estimado em USD.

## Limites de vozes por plano (snapshot 2026)

| Plano | Preço/mês | Créditos/mês | Vozes (slots) | Clonagem |
|---|---:|---:|---:|---|
| Free | $0 | 10k | 3 | sem IVC |
| Starter | $6 | 30k | 10 | IVC |
| Creator | $22 | 121k | 30 | IVC + 1 PVC |
| Pro | $99 | 600k | 160 | IVC + PVC |
| Scale | $299 | 1.8M | 660 | IVC + 3 PVC |
| Business | $990 | 6M | 2.200 | IVC + 10 PVC |

Os valores podem mudar; o painel lê o limite real da conta em
`subscription.voice_limit` e `subscription.professional_voice_limit`.
IVC = Instant Voice Cloning (API). PVC = Professional Voice Cloning, feito no
painel da ElevenLabs (verificação de identidade e ~30 min de áudio).

## Preços no GhostLens (inicial)

- TTS: 1 crédito por 10 caracteres, mínimo 5.
- Voice Changer: ~1,7 crédito por segundo, mínimo 10.
- Criar voz (IVC): 250 créditos.

## Atenção: conta compartilhada

A chave da ElevenLabs é da conta do operador. Todas as vozes criadas pelos
clientes entram na mesma conta e consomem o mesmo `voice_limit`. O painel
mostra `usadas/limite`. Para isolamento por cliente seria necessário uma
conta/workspace ElevenLabs por cliente ou uma camada de ownership no Supabase.

## Env

```
ELEVENLABS_API_KEY=...
ELEVENLABS_TTS_MODEL=eleven_multilingual_v2
ELEVENLABS_STS_MODEL=eleven_multilingual_sts_v2
```

Adicione também na Vercel (Production/Preview) e redeploy.
