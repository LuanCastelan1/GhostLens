'use strict';

const PLANS = Object.freeze({
  Starter: Object.freeze({ devices: 2, active: 1, priceBrl: 97 }),
  'Pro Criador': Object.freeze({ devices: 6, active: 2, priceBrl: 197 }),
  Enterprise: Object.freeze({ devices: 15, active: 5, priceBrl: 497 })
});

function highestActivePhonePlan(accounts) {
  const labels = new Set(accounts.flatMap(account => account.subscriptions)
    .filter(subscription => subscription.status === 'active')
    .flatMap(subscription => subscription.label.split(', ')));
  return Object.keys(PLANS).reverse().find(label => labels.has(label)) || null;
}

module.exports = { PLANS, highestActivePhonePlan };
