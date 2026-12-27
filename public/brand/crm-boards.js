(function(){
  const boards = {
    questions:['Dúvidas','Entrada','Atendendo','Aguardando cliente','Respondido','Resolvido'],
    support:['Problemas técnicos','Entrada','Diagnóstico','Aguardando cliente','Em correção','Validação','Resolvido'],
    lora:['Criação de LoRA','Entrada','Aguardando ficha','Revisão do DNA','Aguardando pagamento','Treinamento','Validação','Entregue'],
    refund:['Reembolsos','Solicitado','Conferir pagamento','Aguardando cliente','Análise','Aprovado','Recusado','Estorno confirmado'],
    billing:['Financeiro','Entrada','Conferência','Aguardando cliente','Regularização','Resolvido'],
    sales:['Vendas','Novo contato','Atendendo','Proposta','Aguardando cliente','Contratado','Sem interesse']
  };
  function route(value) {
    const s=value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
    if (/reembols|estorn|chargeback|dinheiro de volta|devolucao/.test(s)) return 'refund';
    if (/erro|falh|trav|bug|problema|nao (abre|carrega|funciona|gera)|tela preta/.test(s)) return 'support';
    if (/\blora\b|ficha tecnica|cria.{0,12}musa/.test(s)) return 'lora';
    if (/cobranca|pagamento|fatura|cancelar|saldo|duplicado|pix/.test(s)) return 'billing';
    if (/comprar|preco|quanto custa|assinar|contratar|orcamento/.test(s)) return 'sales';
    return 'questions';
  }
  if(typeof module!=='undefined' && module.exports) module.exports={boards,route};
  else window.ghostCRM={boards,route};
})();
