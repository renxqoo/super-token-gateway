import site from '../messages/fr.json';
import auth from '../../modules/auth/messages/fr.json';
import catalog from '../../modules/models/catalog/messages/fr.json';
import demo from '../../modules/demo/messages/fr.json';
import docs from '../../modules/docs/messages/fr.json';
import home from '../../modules/home/messages/fr.json';
import console from '../../modules/console/messages/fr.json';
import analytics from '../../modules/console/analytics/messages/fr.json';
import billing from '../../modules/console/billing/messages/fr.json';
import modelCommon from '../../modules/models/detail/messages/fr.json';
import overview from '../../modules/models/detail/messages/overview/fr.json';
import integration from '../../modules/models/detail/messages/integration/fr.json';
import playground from '../../modules/models/detail/messages/playground/fr.json';

import cmsModel from '../../modules/cms-model-page/messages/fr.json';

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
