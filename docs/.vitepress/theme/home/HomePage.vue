<script setup lang="ts">
import CompilerSection from "./CompilerSection.vue";
import CoverageSection from "./CoverageSection.vue";
import DraftSection from "./DraftSection.vue";
import FamilySection from "./FamilySection.vue";
import FormSection from "./FormSection.vue";
import HeroSection from "./HeroSection.vue";
import PathsSection from "./PathsSection.vue";
import QuerySection from "./QuerySection.vue";
import RefusalSection from "./RefusalSection.vue";
import ScreenSection from "./ScreenSection.vue";
import SkillSection from "./SkillSection.vue";
import StartSection from "./StartSection.vue";
import "./home.css";
</script>

<template>
  <div class="landing">
    <HeroSection />
    <FormSection />
    <ScreenSection />
    <QuerySection />
    <CompilerSection />
    <PathsSection />
    <RefusalSection />
    <DraftSection />
    <CoverageSection />
    <SkillSection />
    <FamilySection />
    <StartSection />
  </div>
</template>
