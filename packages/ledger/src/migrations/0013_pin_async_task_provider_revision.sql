ALTER TABLE public.async_tasks
  ADD COLUMN provider_plugin_id uuid REFERENCES public.plugins(id);

UPDATE public.async_tasks AS task
SET provider_plugin_id = channel.provider_plugin_id
FROM public.channels AS channel
WHERE task.channel_id = channel.id
  AND task.status IN ('QUEUED', 'PROCESSING')
  AND channel.provider_plugin_id IS NOT NULL;
