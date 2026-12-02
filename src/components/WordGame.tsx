import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Course } from '../types';
import { speakPhrase, playAudioChime } from '../utils/audio';
import { Volume2, RotateCcw, Trophy, Sparkles } from 'lucide-react';

interface WordPair {
  id: string;
  target: string;
  english: string;
  clue: string;
  langCode: string;
  audioUrl?: string;
}

const STARTER_WORD_SETS: Record<string, WordPair[]> = {
  'Kiswahili (Swahili)': [
    { id: 'sw1', target: 'Simba', english: 'Lion', clue: 'King of the savanna', langCode: 'sw-KE' },
    { id: 'sw2', target: 'Twiga', english: 'Giraffe', clue: 'Tall spotted neck', langCode: 'sw-KE' },
    { id: 'sw3', target: 'Embe', english: 'Mango', clue: 'Sweet yellow fruit', langCode: 'sw-KE' },
    { id: 'sw4', target: 'Rafiki', english: 'Friend', clue: 'Someone you play with', langCode: 'sw-KE' },
    { id: 'sw5', target: 'Nyumba', english: 'House', clue: 'Where a family lives', langCode: 'sw-KE' },
  ],
  'Chinese (Mandarin)': [
    { id: 'zh1', target: 'Māo (猫)', english: 'Cat', clue: 'Says meow', langCode: 'zh-CN' },
    { id: 'zh2', target: 'Píngguǒ (苹果)', english: 'Apple', clue: 'Crunchy red fruit', langCode: 'zh-CN' },
    { id: 'zh3', target: 'Péngyou (朋友)', english: 'Friend', clue: 'Playmate', langCode: 'zh-CN' },
    { id: 'zh4', target: 'Shuǐ (水)', english: 'Water', clue: 'Fresh drink', langCode: 'zh-CN' },
  ],
  'German (Deutsch)': [
    { id: 'de1', target: 'Hund', english: 'Dog', clue: 'Loyal pet', langCode: 'de-DE' },
    { id: 'de2', target: 'Apfel', english: 'Apple', clue: 'Orchard fruit', langCode: 'de-DE' },
    { id: 'de3', target: 'Sonne', english: 'Sun', clue: 'Shines in the sky', langCode: 'de-DE' },
    { id: 'de4', target: 'Freund', english: 'Friend', clue: 'School buddy', langCode: 'de-DE' },
  ],
  'French (Français)': [
    { id: 'fr1', target: 'Pomme', english: 'Apple', clue: 'Sweet fruit', langCode: 'fr-FR' },
    { id: 'fr2', target: 'Soleil', english: 'Sun', clue: 'Bright warm star', langCode: 'fr-FR' },
    { id: 'fr3', target: 'Chat', english: 'Cat', clue: 'Soft furry pet', langCode: 'fr-FR' },
    { id: 'fr4', target: 'Livre', english: 'Book', clue: 'Has stories inside', langCode: 'fr-FR' },
  ],
};

interface WordGameProps {
  courses: Course[];
  onSaveScore: (courseId: string, score: number, pairsMatched: number) => Promise<void>;
}

function starterSetFor(languageName: string): WordPair[] {
  const language = languageName.toLowerCase();
  const setName = Object.keys(STARTER_WORD_SETS).find((name) => {
    const key = name.toLowerCase();
    return (
      language.includes(key) ||
      key.includes(language) ||
      (key.includes('swahili') && language.includes('kiswahili')) ||
      (key.includes('mandarin') && language.includes('chinese')) ||
      (key.includes('deutsch') && language.includes('german')) ||
      (key.includes('français') && language.includes('french'))
    );
  });
  return setName ? STARTER_WORD_SETS[setName] : [];
}

export const WordGame: React.FC<WordGameProps> = ({ courses, onSaveScore }) => {
  const [selectedCourseId, setSelectedCourseId] = useState(courses[0]?.id || '');
  const [customItems, setCustomItems] = useState<WordPair[]>([]);
  const [loadingItems, setLoadingItems] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [selectedTarget, setSelectedTarget] = useState<string | null>(null);
  const [matchedIds, setMatchedIds] = useState<string[]>([]);
  const [attempts, setAttempts] = useState(0);
  const [score, setScore] = useState(0);
  const [round, setRound] = useState(0);
  const [feedback, setFeedback] = useState('Choose a word, then match it to its English meaning.');
  const [scoreStatus, setScoreStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const selectedCourse = courses.find((course) => course.id === selectedCourseId);

  useEffect(() => {
    if (!courses.some((course) => course.id === selectedCourseId)) {
      setSelectedCourseId(courses[0]?.id || '');
    }
  }, [courses, selectedCourseId]);

  useEffect(() => {
    if (!selectedCourseId) return;
    let active = true;
    setCustomItems([]);
    setLoadingItems(true);
    setLoadError('');

    fetch(`/api/student/word-games?course_id=${encodeURIComponent(selectedCourseId)}`)
      .then(async (response) => {
        if (!response.ok) {
          const data = await response.json().catch(() => null);
          throw new Error(data?.error || 'Unable to load this course’s word game.');
        }
        return response.json();
      })
      .then((data) => {
        if (!active || !Array.isArray(data.items)) return;
        setCustomItems(
          (data.items as Record<string, unknown>[]).map((item) => ({
            id: String(item.id),
            target: String(item.target_word),
            english: String(item.english_translation),
            clue: String(item.clue || 'Say the word, then find its meaning.'),
            langCode: String(item.lang_code || 'en-US'),
            audioUrl: typeof item.audio_url === 'string' ? item.audio_url : undefined,
          }))
        );
      })
      .catch((error: unknown) => {
        if (active) {
          setLoadError(
            error instanceof Error ? error.message : 'Unable to load this course’s word game.'
          );
        }
      })
      .finally(() => {
        if (active) setLoadingItems(false);
      });

    return () => {
      active = false;
    };
  }, [selectedCourseId]);

  const pairs = useMemo(
    () =>
      customItems.length > 0
        ? customItems
        : starterSetFor(selectedCourse?.languageName || ''),
    [customItems, selectedCourse?.languageName]
  );
  const shuffledEnglish = useMemo(() => {
    const shuffled = [...pairs];
    for (let index = shuffled.length - 1; index > 0; index--) {
      const swapIndex = Math.floor(Math.random() * (index + 1));
      [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
    }
    return shuffled;
  }, [pairs, round]);

  const handleReset = () => {
    setSelectedTarget(null);
    setMatchedIds([]);
    setAttempts(0);
    setScore(0);
    setRound((currentRound) => currentRound + 1);
    setScoreStatus('idle');
    setFeedback('Choose a word, then match it to its English meaning.');
  };

  const handleCourseChange = (courseId: string) => {
    setSelectedCourseId(courseId);
    handleReset();
  };

  const handleSelectTarget = (pair: WordPair) => {
    if (matchedIds.includes(pair.id)) return;
    setSelectedTarget(pair.id);
    setScoreStatus('idle');
    audioRef.current?.pause();
    if (pair.audioUrl) {
      const audio = new Audio(pair.audioUrl);
      audioRef.current = audio;
      audio.play().catch(() => {
        setFeedback('Could not play the tutor recording. Check your connection and try again.');
      });
    } else {
      void speakPhrase(pair.target.replace(/\s*\(.*?\)/g, ''), pair.langCode);
    }
    setFeedback(`Selected “${pair.target}” — now tap its English match.`);
  };

  const handleSelectEnglish = async (pair: WordPair) => {
    if (!selectedTarget || matchedIds.includes(pair.id)) return;
    setAttempts((currentAttempts) => currentAttempts + 1);

    if (selectedTarget !== pair.id) {
      setSelectedTarget(null);
      setFeedback('Not quite — listen again and try another match!');
      return;
    }

    const matchedPair = pairs.find((candidate) => candidate.id === selectedTarget);
    const nextMatched = [...matchedIds, pair.id];
    const nextScore = score + 25;
    setMatchedIds(nextMatched);
    setScore(nextScore);
    setSelectedTarget(null);
    playAudioChime('success');
    setFeedback(`Great job! “${matchedPair?.target}” means “${matchedPair?.english}”.`);

    if (nextMatched.length === pairs.length && selectedCourse) {
      setScoreStatus('saving');
      try {
        await onSaveScore(selectedCourse.id, nextScore, nextMatched.length);
        setScoreStatus('saved');
      } catch {
        setScoreStatus('error');
      }
    }
  };

  if (!selectedCourse) {
    return (
      <div className="bg-white border border-[#E5E3DC] rounded-2xl p-6">
        Enroll in a children’s course to play its word game.
      </div>
    );
  }

  if (loadError) {
    return (
      <div role="alert" className="bg-white border border-red-200 rounded-2xl p-6 text-sm text-red-700">
        {loadError}
      </div>
    );
  }

  if (loadingItems) {
    return (
      <div className="bg-white border border-[#E5E3DC] rounded-2xl p-6 text-sm text-[#52525B]">
        Loading {selectedCourse.languageName} game…
      </div>
    );
  }

  if (pairs.length === 0) {
    return (
      <div className="bg-white border border-[#E5E3DC] rounded-2xl p-6 space-y-2">
        <h3 className="font-display text-xl font-semibold text-[#18181B]">
          {selectedCourse.languageName} word game
        </h3>
        <p className="text-sm text-[#52525B]">
          Your tutor is preparing words for this course. Check back soon.
        </p>
        {courses.length > 1 && (
          <select
            value={selectedCourseId}
            onChange={(event) => handleCourseChange(event.target.value)}
            className="mt-2 px-3 py-2 rounded-lg border border-[#D4D4D8] bg-white"
          >
            {courses.map((course) => (
              <option key={course.id} value={course.id}>
                {course.languageName} · {course.title}
              </option>
            ))}
          </select>
        )}
      </div>
    );
  }

  const completed = matchedIds.length === pairs.length;

  return (
    <div className="bg-white border border-[#E5E3DC] rounded-2xl p-6 sm:p-8 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-[#E5E3DC]">
        <div className="space-y-2">
          <div className="text-xs font-semibold text-[#B45309]">
            Children’s course activity · {selectedCourse.languageName}
          </div>
          <h3 className="font-display text-2xl font-semibold text-[#18181B]">
            Word &amp; Meaning Match
          </h3>
          <p className="text-xs text-[#52525B]">{feedback}</p>
          {customItems.length > 0 && (
            <p className="text-[11px] text-[#71717A]">
              Tutor-created words for {selectedCourse.title}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <div className="px-3.5 py-2 rounded-xl bg-[#F3F2EE] border border-[#E5E3DC] text-xs font-mono tabular-nums">
            Score: <strong className="text-[#0F6B4B]">{score}</strong> · {matchedIds.length}/
            {pairs.length}
          </div>
          <button
            type="button"
            onClick={handleReset}
            className="px-3 py-2 rounded-xl border border-[#E5E3DC] hover:bg-[#F3F2EE] text-xs font-medium flex items-center gap-1.5"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset</span>
          </button>
        </div>
      </div>

      {courses.length > 1 && (
        <label className="block text-xs font-medium text-[#3F3F46]">
          Choose children’s course
          <select
            value={selectedCourseId}
            onChange={(event) => handleCourseChange(event.target.value)}
            className="mt-1 block w-full sm:max-w-xl px-3 py-2 rounded-lg border border-[#D4D4D8] bg-white"
          >
            {courses.map((course) => (
              <option key={course.id} value={course.id}>
                {course.languageName} · {course.title}
              </option>
            ))}
          </select>
        </label>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="space-y-3">
          <div className="text-xs font-semibold text-[#71717A]">
            1. Tap a {selectedCourse.languageName} word to hear it
          </div>
          {pairs.map((pair) => {
            const isMatched = matchedIds.includes(pair.id);
            const isSelected = selectedTarget === pair.id;
            return (
              <button
                key={pair.id}
                type="button"
                onClick={() => handleSelectTarget(pair)}
                disabled={isMatched}
                className={`w-full p-4 rounded-xl border text-left flex items-center justify-between transition-all ${
                  isMatched
                    ? 'bg-[#0F6B4B]/10 border-[#0F6B4B]/40 text-[#0F6B4B]'
                    : isSelected
                      ? 'bg-[#FFFBEB] border-[#B45309] ring-1 ring-[#B45309]'
                      : 'bg-[#FAFAF8] border-[#E5E3DC] hover:border-[#0F6B4B]'
                }`}
              >
                <div>
                  <div className="font-semibold text-base text-[#18181B]">{pair.target}</div>
                  <div className="text-xs text-[#71717A]">Clue: {pair.clue}</div>
                </div>
                <Volume2 className="w-4 h-4 text-[#0F6B4B] shrink-0" />
              </button>
            );
          })}
        </div>

        <div className="space-y-3">
          <div className="text-xs font-semibold text-[#71717A]">2. Tap the English meaning</div>
          {shuffledEnglish.map((pair) => {
            const isMatched = matchedIds.includes(pair.id);
            return (
              <button
                key={pair.id}
                type="button"
                onClick={() => void handleSelectEnglish(pair)}
                disabled={isMatched || !selectedTarget}
                className={`w-full p-4 rounded-xl border text-left flex items-center justify-between transition-all disabled:cursor-not-allowed ${
                  isMatched
                    ? 'bg-[#0F6B4B]/10 border-[#0F6B4B]/40 text-[#0F6B4B]'
                    : 'bg-white border-[#E5E3DC] hover:border-[#B45309]'
                }`}
              >
                <span className="font-semibold text-base text-[#18181B]">{pair.english}</span>
                {isMatched && <Sparkles className="w-4 h-4 text-[#0F6B4B]" />}
              </button>
            );
          })}
        </div>
      </div>

      {completed && (
        <div className="p-4 rounded-xl bg-[#0F6B4B]/10 border border-[#0F6B4B]/30 flex items-center justify-between gap-4 text-xs text-[#0F6B4B]">
          <div className="flex items-center gap-2 font-semibold">
            <Trophy className="w-4 h-4" />
            <span>
              Round complete: {score} points in {attempts} attempts.
              {scoreStatus === 'saving' && ' Saving progress…'}
              {scoreStatus === 'saved' && ' Progress saved.'}
              {scoreStatus === 'error' && ' Score could not be saved; try completing a new round later.'}
            </span>
          </div>
          <button
            type="button"
            onClick={handleReset}
            className="px-3 py-1.5 bg-[#0F6B4B] text-white rounded-lg font-semibold shrink-0"
          >
            Play Again
          </button>
        </div>
      )}
    </div>
  );
};
