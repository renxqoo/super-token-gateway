import site from '../messages/es.json';
import auth from '../../modules/auth/messages/es.json';
import catalog from '../../modules/models/catalog/messages/es.json';
import demo from '../../modules/demo/messages/es.json';
import docs from '../../modules/docs/messages/es.json';
import home from '../../modules/home/messages/es.json';
import console from '../../modules/console/messages/es.json';
import analytics from '../../modules/console/analytics/messages/es.json';
import billing from '../../modules/console/billing/messages/es.json';
import modelCommon from '../../modules/models/detail/messages/es.json';
import overview from '../../modules/models/detail/messages/overview/es.json';
import integration from '../../modules/models/detail/messages/integration/es.json';
import playground from '../../modules/models/detail/messages/playground/es.json';

import cmsModel from '../../modules/cms-model-page/messages/es.json';

export default {
  site,
  cmsModel,
  auth,
  catalog,
  demo,
  docs,
  home,
  console,
  analytics,
  billing,
  modelDetail: { ...modelCommon, overview, integration, playground },
};
