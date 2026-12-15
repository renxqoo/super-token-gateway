import site from '../messages/zh.json';
import auth from '../../modules/auth/messages/zh.json';
import catalog from '../../modules/models/catalog/messages/zh.json';
import demo from '../../modules/demo/messages/zh.json';
import docs from '../../modules/docs/messages/zh.json';
import home from '../../modules/home/messages/zh.json';
import console from '../../modules/console/messages/zh.json';
import analytics from '../../modules/console/analytics/messages/zh.json';
import billing from '../../modules/console/billing/messages/zh.json';
import modelCommon from '../../modules/models/detail/messages/zh.json';
import overview from '../../modules/models/detail/messages/overview/zh.json';
import integration from '../../modules/models/detail/messages/integration/zh.json';
import playground from '../../modules/models/detail/messages/playground/zh.json';

import cmsModel from '../../modules/cms-model-page/messages/zh.json';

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
