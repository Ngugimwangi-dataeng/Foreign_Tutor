import React, { useEffect, useRef, useState } from 'react';

interface JitsiMeetExternalAPI {
  addEventListener(
    event: 'videoConferenceJoined',
    listener: () => void
  ): void;
  dispose(): void;
}

interface JitsiMeetExternalAPIConstructor {
  new (
    domain: string,
    options: {
      roomName: string;
      parentNode: HTMLElement;
      width: string;
      height: number;
      userInfo: { displayName: string };
      configOverwrite: { prejoinPageEnabled: boolean };
    }
  ): JitsiMeetExternalAPI;
}

declare global {
  interface Window {
    JitsiMeetExternalAPI?: JitsiMeetExternalAPIConstructor;
  }
}

interface JitsiMeetingProps {
  roomUrl: string;
  displayName: string;
  onJoined?: () => void;
}

let apiScriptPromise: Promise<void> | null = null;

function loadJitsiApi(): Promise<void> {
  if (window.JitsiMeetExternalAPI) return Promise.resolve();
  if (apiScriptPromise) return apiScriptPromise;

  apiScriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://meet.jit.si/external_api.js';
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      apiScriptPromise = null;
      reject(new Error('Unable to load the live classroom.'));
    };
    document.head.appendChild(script);
  });

  return apiScriptPromise;
}

export const JitsiMeeting: React.FC<JitsiMeetingProps> = ({
  roomUrl,
  displayName,
  onJoined,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const onJoinedRef = useRef(onJoined);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    onJoinedRef.current = onJoined;
  }, [onJoined]);

  useEffect(() => {
    let active = true;
    let meeting: JitsiMeetExternalAPI | null = null;

    const startMeeting = async () => {
      try {
        const parsedUrl = new URL(roomUrl);
        const roomName = parsedUrl.pathname.replace(/^\/+|\/+$/g, '');
        if (
          parsedUrl.protocol !== 'https:' ||
          parsedUrl.hostname !== 'meet.jit.si' ||
          !roomName
        ) {
          throw new Error('This live classroom link is invalid.');
        }

        await loadJitsiApi();
        if (!active) return;
        if (!containerRef.current) {
          throw new Error('Unable to mount the live classroom.');
        }
        if (!window.JitsiMeetExternalAPI) {
          throw new Error('The live classroom failed to initialize.');
        }

        meeting = new window.JitsiMeetExternalAPI('meet.jit.si', {
          roomName,
          parentNode: containerRef.current,
          width: '100%',
          height: 460,
          userInfo: { displayName },
          configOverwrite: { prejoinPageEnabled: false },
        });
        meeting.addEventListener('videoConferenceJoined', () => onJoinedRef.current?.());
      } catch (meetingError) {
        if (active) {
          setError(
            meetingError instanceof Error
              ? meetingError.message
              : 'Unable to start the live classroom.'
          );
        }
      }
    };

    void startMeeting();
    return () => {
      active = false;
      meeting?.dispose();
    };
  }, [displayName, roomUrl]);

  return (
    <>
      {error && (
        <p role="alert" className="p-4 text-sm text-red-700">
          {error}
        </p>
      )}
      <div ref={containerRef} className="w-full min-h-[460px] bg-[#18181B]" />
    </>
  );
};
