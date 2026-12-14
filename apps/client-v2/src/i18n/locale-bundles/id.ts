import site from '../messages/id.json';
import auth from '../../modules/auth/messages/id.json';
import catalog from '../../modules/models/catalog/messages/id.json';
import demo from '../../modules/demo/messages/id.json';
import docs from '../../modules/docs/messages/id.json';
import home from '../../modules/home/messages/id.json';
import console from '../../modules/console/messages/id.json';
import analytics from '../../modules/console/analytics/messages/id.json';
import billing from '../../modules/console/billing/messages/id.json';
import modelCommon from '../../modules/models/detail/messages/id.json';
import overview from '../../modules/models/detail/messages/overview/id.json';
import integration from '../../modules/models/detail/messages/integration/id.json';
import playground from '../../modules/models/detail/messages/playground/id.json';

import cmsModel from '../../modules/cms-model-page/messages/id.json';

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
