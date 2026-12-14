import { StudioPage, type StudioPageProps } from '../studio-page';
export default function Page(props: StudioPageProps) {
  return <StudioPage {...props} route="/create" />;
}
