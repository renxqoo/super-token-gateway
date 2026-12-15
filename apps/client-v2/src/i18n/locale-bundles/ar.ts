import site from '../messages/ar.json';
import auth from '../../modules/auth/messages/ar.json';
import catalog from '../../modules/models/catalog/messages/ar.json';
import demo from '../../modules/demo/messages/ar.json';
import docs from '../../modules/docs/messages/ar.json';
import home from '../../modules/home/messages/ar.json';
import console from '../../modules/console/messages/ar.json';
import analytics from '../../modules/console/analytics/messages/ar.json';
import billing from '../../modules/console/billing/messages/ar.json';
import modelCommon from '../../modules/models/detail/messages/ar.json';
import overview from '../../modules/models/detail/messages/overview/ar.json';
import integration from '../../modules/models/detail/messages/integration/ar.json';
import playground from '../../modules/models/detail/messages/playground/ar.json';

import cmsModel from '../../modules/cms-model-page/messages/ar.json';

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
