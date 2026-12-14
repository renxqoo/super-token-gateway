import site from '../messages/zh-TW.json';
import auth from '../../modules/auth/messages/zh-TW.json';
import catalog from '../../modules/models/catalog/messages/zh-TW.json';
import demo from '../../modules/demo/messages/zh-TW.json';
import docs from '../../modules/docs/messages/zh-TW.json';
import home from '../../modules/home/messages/zh-TW.json';
import console from '../../modules/console/messages/zh-TW.json';
import analytics from '../../modules/console/analytics/messages/zh-TW.json';
import billing from '../../modules/console/billing/messages/zh-TW.json';
import modelCommon from '../../modules/models/detail/messages/zh-TW.json';
import overview from '../../modules/models/detail/messages/overview/zh-TW.json';
import integration from '../../modules/models/detail/messages/integration/zh-TW.json';
import playground from '../../modules/models/detail/messages/playground/zh-TW.json';

import cmsModel from '../../modules/cms-model-page/messages/zh-TW.json';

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
