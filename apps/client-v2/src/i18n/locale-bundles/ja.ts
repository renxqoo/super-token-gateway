import site from '../messages/ja.json';
import auth from '../../modules/auth/messages/ja.json';
import catalog from '../../modules/models/catalog/messages/ja.json';
import demo from '../../modules/demo/messages/ja.json';
import docs from '../../modules/docs/messages/ja.json';
import home from '../../modules/home/messages/ja.json';
import console from '../../modules/console/messages/ja.json';
import analytics from '../../modules/console/analytics/messages/ja.json';
import billing from '../../modules/console/billing/messages/ja.json';
import modelCommon from '../../modules/models/detail/messages/ja.json';
import overview from '../../modules/models/detail/messages/overview/ja.json';
import integration from '../../modules/models/detail/messages/integration/ja.json';
import playground from '../../modules/models/detail/messages/playground/ja.json';

import cmsModel from '../../modules/cms-model-page/messages/ja.json';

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
