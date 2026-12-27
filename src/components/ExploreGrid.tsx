import React, { useState, useMemo, useEffect } from 'react';
import { ChevronDown, Dices } from 'lucide-react';
import { MediaItem } from '../types';
import {
  GENRES_LIST,
  LANGUAGES_LIST,
  PLATFORMS_LIST,
} from '../data/mockData';
import { MediaCard } from './MediaCard';
import { availabilityService } from '../services/availability';
import { GlassButton } from './GlassButton';

interface ExploreGridProps {
  mediaCatalog: MediaItem[];
  onPlay: (item: MediaItem) => void;
  onOpenDetails: (item: MediaItem) => void;
  onToggleWatchlist?: (item: MediaItem) => void;
  isInWatchlist?: (id: string) => boolean;
  initialType?: 'all' | 'movie' | 'series' | 'anime';
}

export const ExploreGrid: React.FC<ExploreGridProps> = ({
  mediaCatalog,
  onPlay,
  onOpenDetails,
  onToggleWatchlist,
  isInWatchlist,
  initialType = 'all',
}) => {
  const [selectedType, setSelectedType] = useState<'all' | 'movie' | 'series'>(
    initialType === 'anime' ? 'series' : (initialType as 'all' | 'movie' | 'series')
  );
  const [selectedGenre, setSelectedGenre] = useState<string>('All');
  const [selectedYear, setSelectedYear] = useState<string>('All');
  const [selectedRating, setSelectedRating] = useState<string>('All');
  const [selectedLanguage, setSelectedLanguage] = useState<string>('All');
  const [selectedPlatform, setSelectedPlatform] = useState<string>('All');
  const [sortBy, setSortBy] = useState<'popularity' | 'rating' | 'newest'>('popularity');

  useEffect(() => {
    setSelectedType(initialType === 'anime' ? 'series' : (initialType as 'all' | 'movie' | 'series'));
  }, [initialType]);

  // Filter & sort logic
  const filteredItems = useMemo(() => {
    return mediaCatalog.filter((item) => {
      // Verified catalog availability (also show upcoming unreleased titles without Play button)
      const avail = availabilityService.checkAvailability(item);
      if (!avail.isAvailable && avail.confidence !== 'unreleased') return false;

      // Type
      if (selectedType !== 'all') {
        if (selectedType === 'movie' && item.type !== 'movie') return false;
        if (selectedType === 'series' && item.type !== 'series' && item.type !== 'anime') return false;
      }
      // Genre
      if (selectedGenre !== 'All' && !item.genres.includes(selectedGenre)) {
        return false;
      }
      // Year
      if (selectedYear !== 'All') {
        if (selectedYear === '2026' && item.releaseYear !== 2026) return false;
        if (selectedYear === '2025' && item.releaseYear !== 2025) return false;
        if (selectedYear === '2024' && item.releaseYear !== 2024) return false;
        if (selectedYear === '2020-2023' && (item.releaseYear < 2020 || item.releaseYear > 2023)) return false;
        if (selectedYear === 'Classics' && item.releaseYear >= 2020) return false;
      }
      // Rating
      if (selectedRating !== 'All') {
        const minRating = parseFloat(selectedRating);
        if (item.rating < minRating) return false;
      }
      // Language
      if (selectedLanguage !== 'All' && item.language !== selectedLanguage) {
        return false;
      }
      // Platform / Service
      if (selectedPlatform !== 'All' && item.platform !== selectedPlatform) {
        return false;
      }
      return true;
    }).sort((a, b) => {
      if (sortBy === 'popularity') {
        return (a.topTenRank || 99) - (b.topTenRank || 99);
      }
      if (sortBy === 'rating') {
        return b.rating - a.rating;
      }
      if (sortBy === 'newest') {
        return b.releaseYear - a.releaseYear;
      }
      return 0;
    });
  }, [mediaCatalog, selectedType, selectedGenre, selectedYear, selectedRating, selectedLanguage, selectedPlatform, sortBy]);

  // "Pick one for me" random title selector
  const handlePickRandom = () => {
    if (!filteredItems.length) return;
    const randomIndex = Math.floor(Math.random() * filteredItems.length);
    const chosen = filteredItems[randomIndex];
    onOpenDetails(chosen);
  };

  return (
    <section className="discover w-full px-[4.5vw] py-8 text-left">
      {/* 7Movies Toolbar & Filters */}
      <div className="dz-head">
        <div className="dz-filters" role="toolbar" aria-label="Filters">
          {/* Segmented Type Pill */}
          <span className="dz-type" role="group" aria-label="Movies or TV shows">
            <GlassButton
              variant="navigation"
              size="sm"
              shape="pill"
              active={selectedType === 'all'}
              aria-pressed={selectedType === 'all'}
              onClick={() => setSelectedType('all')}
              className="dz-type-btn"
            >
              All
            </GlassButton>
            <GlassButton
              variant="navigation"
              size="sm"
              shape="pill"
              active={selectedType === 'movie'}
              aria-pressed={selectedType === 'movie'}
              onClick={() => setSelectedType('movie')}
              className="dz-type-btn"
            >
              Movies
            </GlassButton>
            <GlassButton
              variant="navigation"
              size="sm"
              shape="pill"
              active={selectedType === 'series'}
              aria-pressed={selectedType === 'series'}
              onClick={() => setSelectedType('series')}
              className="dz-type-btn"
            >
              TV shows
            </GlassButton>
          </span>

          {/* Genre Filter */}
          <div className="relative inline-block">
            <select
              value={selectedGenre}
              onChange={(e) => setSelectedGenre(e.target.value)}
              className="dz-filter lg-select appearance-none pr-8"
              aria-label="Genre"
            >
              <option value="All" className="bg-[#111215] text-white">Genre: Any</option>
              {GENRES_LIST.filter(g => g !== 'All Genres').map(g => (
                <option key={g} value={g} className="bg-[#111215] text-white">{g}</option>
              ))}
            </select>
            <ChevronDown className="w-3.5 h-3.5 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none opacity-60" />
          </div>

          {/* Year Filter */}
          <div className="relative inline-block">
            <select
              value={selectedYear}
              onChange={(e) => setSelectedYear(e.target.value)}
              className="dz-filter lg-select appearance-none pr-8"
              aria-label="Year"
            >
              <option value="All" className="bg-[#111215] text-white">Year: Any</option>
              <option value="2026" className="bg-[#111215] text-white">2026</option>
              <option value="2025" className="bg-[#111215] text-white">2025</option>
              <option value="2024" className="bg-[#111215] text-white">2024</option>
              <option value="2020-2023" className="bg-[#111215] text-white">2020–2023</option>
              <option value="Classics" className="bg-[#111215] text-white">Classics</option>
            </select>
            <ChevronDown className="w-3.5 h-3.5 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none opacity-60" />
          </div>

          {/* Rating Filter */}
          <div className="relative inline-block">
            <select
              value={selectedRating}
              onChange={(e) => setSelectedRating(e.target.value)}
              className="dz-filter lg-select appearance-none pr-8"
              aria-label="Rating"
            >
              <option value="All" className="bg-[#111215] text-white">Rating: Any</option>
              <option value="8.5" className="bg-[#111215] text-white">★ 8.5+ Top Rated</option>
              <option value="8.0" className="bg-[#111215] text-white">★ 8.0+ High</option>
              <option value="7.0" className="bg-[#111215] text-white">★ 7.0+ Popular</option>
            </select>
            <ChevronDown className="w-3.5 h-3.5 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none opacity-60" />
          </div>

          {/* Language Filter */}
          <div className="relative inline-block">
            <select
              value={selectedLanguage}
              onChange={(e) => setSelectedLanguage(e.target.value)}
              className="dz-filter lg-select appearance-none pr-8"
              aria-label="Language"
            >
              <option value="All" className="bg-[#111215] text-white">Language: Any</option>
              {LANGUAGES_LIST.filter(l => l !== 'All Languages').map(l => (
                <option key={l} value={l} className="bg-[#111215] text-white">{l}</option>
              ))}
            </select>
            <ChevronDown className="w-3.5 h-3.5 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none opacity-60" />
          </div>

          {/* Service / Platform Filter */}
          <div className="relative inline-block">
            <select
              value={selectedPlatform}
              onChange={(e) => setSelectedPlatform(e.target.value)}
              className="dz-filter lg-select appearance-none pr-8"
              aria-label="Service"
            >
              <option value="All" className="bg-[#111215] text-white">Service: Any</option>
              {PLATFORMS_LIST.map(p => (
                <option key={p.name} value={p.name} className="bg-[#111215] text-white">{p.name}</option>
              ))}
            </select>
            <ChevronDown className="w-3.5 h-3.5 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none opacity-60" />
          </div>

          {/* Sort By Filter (Far Right) */}
          <span className="dz-sort ml-auto">
            <div className="relative inline-block">
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as any)}
                className="dz-filter lg-select appearance-none pr-8"
                aria-label="Sort by"
              >
                <option value="popularity" className="bg-[#111215] text-white">Sort: Most popular</option>
                <option value="rating" className="bg-[#111215] text-white">Sort: Highest rated</option>
                <option value="newest" className="bg-[#111215] text-white">Sort: Release date</option>
              </select>
              <ChevronDown className="w-3.5 h-3.5 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none opacity-60" />
            </div>
          </span>
        </div>

        {/* Secondary Meta Bar */}
        <div className="dz-bar flex items-center justify-between border-t border-white/12 pt-4 mt-5 text-xs text-[#9a9ba1] font-mono uppercase tracking-wider flex-wrap gap-3">
          <span className="dz-count text-[#c9c7cc] flex items-center gap-2">
            <span className="w-1.5 h-1.5 rounded-full bg-[#2FBF71] shadow-[0_0_8px_#2FBF71]" />
            <span>{filteredItems.length} titles ready to stream</span>
          </span>

          <span className="dz-bar-actions">
            <GlassButton
              variant="pill"
              size="sm"
              shape="pill"
              refractive={true}
              onClick={handlePickRandom}
              className="font-mono uppercase tracking-wider text-[#f3f0ea]"
              leftIcon={<Dices className="w-3.5 h-3.5" />}
            >
              <span>Pick one for me</span>
            </GlassButton>
          </span>
        </div>
      </div>

      {/* 7Movies Results Grid */}
      <div className="dz-grid mt-6">
        {filteredItems.map((item) => (
          <MediaCard
            key={item.id}
            item={item}
            onPlay={onPlay}
            onOpenDetails={onOpenDetails}
            onToggleWatchlist={onToggleWatchlist}
            isInWatchlist={isInWatchlist ? isInWatchlist(item.id) : false}
          />
        ))}
      </div>
    </section>
  );
};
