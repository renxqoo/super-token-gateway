import {
  TabbedPageLayout as SharedTabbedPageLayout,
  type PageTab,
  type TabbedPageLayoutProps as SharedTabbedPageLayoutProps,
} from '@gateway/console-ui/page/tabbed-page-layout'
import { PageLayout } from './page-layout'

export type { PageTab }

export type TabbedPageLayoutProps = Omit<SharedTabbedPageLayoutProps, 'layout'>

export function TabbedPageLayout(props: TabbedPageLayoutProps) {
  return <SharedTabbedPageLayout {...props} layout={PageLayout} />
}
