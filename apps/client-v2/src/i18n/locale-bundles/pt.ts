import site from '../messages/pt.json';
import auth from '../../modules/auth/messages/pt.json';
import catalog from '../../modules/models/catalog/messages/pt.json';
import demo from '../../modules/demo/messages/pt.json';
import docs from '../../modules/docs/messages/pt.json';
import home from '../../modules/home/messages/pt.json';
import console from '../../modules/console/messages/pt.json';
import analytics from '../../modules/console/analytics/messages/pt.json';
import billing from '../../modules/console/billing/messages/pt.json';
import modelCommon from '../../modules/models/detail/messages/pt.json';
import overview from '../../modules/models/detail/messages/overview/pt.json';
import integration from '../../modules/models/detail/messages/integration/pt.json';
import playground from '../../modules/models/detail/messages/playground/pt.json';

import cmsModel from '../../modules/cms-model-page/messages/pt.json';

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
