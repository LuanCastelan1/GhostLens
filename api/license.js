// Roteador único de licenças/pagamentos (consolidação Vercel Hobby: <=12 funções).
// As rotas públicas antigas continuam valendo via rewrites no vercel.json:
//   /api/create_credit_pix        -> /api/license?route=create_credit_pix
//   /api/create_license_checkout  -> /api/license?route=create_license_checkout
//   /api/create_license_pix       -> /api/license?route=create_license_pix
//   /api/license_lookup           -> /api/license?route=license_lookup
//   /api/license_session          -> /api/license?route=license_session
//   /api/license_transfer         -> /api/license?route=license_transfer
//   /api/my_license               -> /api/license?route=my_license
//   /api/verify_license           -> /api/license?route=verify_license
// Os handlers originais vivem em lib/api-handlers/ sem mudança de lógica.
const handlers = {
  create_credit_pix: require('../lib/api-handlers/create_credit_pix'),
  create_license_checkout: require('../lib/api-handlers/create_license_checkout'),
  create_license_pix: require('../lib/api-handlers/create_license_pix'),
  license_lookup: require('../lib/api-handlers/license_lookup'),
  license_session: require('../lib/api-handlers/license_session'),
  license_transfer: require('../lib/api-handlers/license_transfer'),
  my_license: require('../lib/api-handlers/my_license'),
  verify_license: require('../lib/api-handlers/verify_license'),
};

module.exports = async (req, res) => {
  const route = String((req.query && req.query.route) || '').trim();
  const handler = handlers[route];
  if (!handler) {
    return res.status(404).json({ error: 'route_not_found', routes: Object.keys(handlers) });
  }
  return handler(req, res);
};
