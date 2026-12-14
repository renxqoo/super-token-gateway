import site from '../messages/en.json';
import auth from '../../modules/auth/messages/en.json';
import catalog from '../../modules/models/catalog/messages/en.json';
import demo from '../../modules/demo/messages/en.json';
import docs from '../../modules/docs/messages/en.json';
import home from '../../modules/home/messages/en.json';
import console from '../../modules/console/messages/en.json';
import analytics from '../../modules/console/analytics/messages/en.json';
import billing from '../../modules/console/billing/messages/en.json';
import modelCommon from '../../modules/models/detail/messages/en.json';
import overview from '../../modules/models/detail/messages/overview/en.json';
import integration from '../../modules/models/detail/messages/integration/en.json';
import playground from '../../modules/models/detail/messages/playground/en.json';

import cmsModel from '../../modules/cms-model-page/messages/en.json';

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
