'use strict';

const { join } = require('node:path');
const { getKieBalance } = require('../lib/kie-balance');

const scenarios = [
  { name: 'Nano Banana 3 · 1K', credits: 4, basis: 'medido' },
  { name: 'Grok Imagine 1.5 · 720p · 6 s', credits: 27, basis: 'medido' },
  { name: 'Gemini Omni Flash · 720p · 5 s', credits: 45, basis: 'medido' },
  { name: 'Kling 2.6 Motion Control · 720p · 3 s', credits: 37.8, basis: 'tabela' },
  { name: 'Kling 2.6 Motion Control · 720p · 5 s', credits: 63, basis: 'tabela' }
];

async function main() {
  const [option, value, ...extra] = process.argv.slice(2);
  if (option && (option !== '--simulate' || !value || extra.length || !/^\d+(?:\.\d+)?$/.test(value) || !Number.isFinite(Number(value)))) {
    throw new Error('Uso: node tools/kie-balance.cjs [--simulate créditos]');
  }
  if (!option && !process.env.KIE_API_KEY) process.loadEnvFile(join(__dirname, '..', '.env.local'));
  const balance = option ? Number(value) : (await getKieBalance()).balance;
  console.log(`${option ? 'Saldo simulado' : 'Saldo Kie.ai'}: ${balance.toLocaleString('pt-BR')} créditos`);
  console.table(scenarios.map(({ name, credits, basis }) => ({
    modelo: name,
    'créditos por geração': credits,
    'base do custo': basis,
    'gerações com todo o saldo': Math.floor(balance / credits)
  })));
}

main().catch((error) => {
  console.error(error.code === 'ENOENT' ? 'Arquivo .env.local não encontrado.' : error.message);
  process.exitCode = 1;
});
