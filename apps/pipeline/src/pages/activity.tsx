import { ActivityList } from "../components/activity-list.tsx";
import { ReadingPage } from "../components/page.tsx";

export const ActivityPage = () => (
  <ReadingPage title="Activity">
    <ActivityList />
  </ReadingPage>
);
