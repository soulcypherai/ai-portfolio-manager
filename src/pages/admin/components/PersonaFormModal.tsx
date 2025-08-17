import { useEffect, useState, useRef } from 'react';
import { X, Upload, AlertCircle, CheckCircle, Loader2, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { TagInput } from '@/components/ui/TagInput';
import { ReferenceOutfitsManager } from './ReferenceOutfitsManager';
import { EXERCISE } from '@/lib/exercises';
import { toast } from 'sonner';

const API_URL = import.meta.env.VITE_SERVER_URL || 'http://localhost:3005';
const IS_PRODUCTION = import.meta.env.PROD;

export interface Persona {
  id?: string;
  slug?: string;
  name: string;
  description?: string;
  voiceId: string;
  modelUri?: string;
  imageUrl?: string;
  xUrl?: string;
  pricingPerMin: number;
  is_published: boolean;
  category?: string;
  preferredGenres?: string[];
  audioReferences?: string[];
  vision_enabled?: boolean;
  vision_capture_interval?: number;
  systemPrompt: string;
  personality?: string | any;
  meta?: any;
  referenceOutfits?: any[];
  provider?: 'rpm' | 'hedra';
  hedraConfig?: any;
  createdAt?: string;
  updatedAt?: string;
}

interface PersonaFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  persona?: Persona | null;
  onSave: (persona: Persona) => Promise<void>;
  title?: string;
}

export const PersonaFormModal: React.FC<PersonaFormModalProps> = ({
  isOpen,
  onClose,
  persona,
  onSave,
  title = 'Persona Form'
}) => {
  const [isUploadingImage, setIsUploadingImage] = useState(false);
  const [isUploadingModel, setIsUploadingModel] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const modelFileInputRef = useRef<HTMLInputElement>(null);
  const hedraFileInputRef = useRef<HTMLInputElement>(null);
  
  // Hedra avatar states
  const [hedraAvatarStatus, setHedraAvatarStatus] = useState<{
    hasAvatar: boolean;
    avatarId?: string;
    imageUrl?: string;
  }>({ hasAvatar: false });
  const [isCreatingHedraAvatar, setIsCreatingHedraAvatar] = useState(false);
  const [hedraCreationOption, setHedraCreationOption] = useState<'upload' | 'profile'>('upload');
  const [showReplaceConfirm, setShowReplaceConfirm] = useState(false);
  
  const [formData, setFormData] = useState<Persona>({
    name: '',
    description: '',
    voiceId: 'pNInz6obpgDQGcFmaJgB',
    modelUri: '',
    imageUrl: '',
    xUrl: '',
    pricingPerMin: 30,
    is_published: false,
    category: '',
    preferredGenres: [],
    audioReferences: [],
    vision_enabled: false,
    vision_capture_interval: 5,
    systemPrompt: '',
    personality: '{}',
    meta: {},
    referenceOutfits: [],
    provider: 'rpm',
    hedraConfig: {}
  });
  const [isSaving, setIsSaving] = useState(false);

  // Check Hedra avatar status when persona changes or is loaded
  useEffect(() => {
    if (persona?.id) {
      checkHedraAvatarStatus(persona.id);
    }
  }, [persona?.id]);
  
  const checkHedraAvatarStatus = async (personaId: string) => {
    try {
      const response = await fetch(`${API_URL}/api/admin/personas/${personaId}/hedra-status`, {
        credentials: 'include'
      });
      if (response.ok) {
        const status = await response.json();
        setHedraAvatarStatus(status);
      }
    } catch (error) {
      console.error('Error checking Hedra avatar status:', error);
    }
  };

  useEffect(() => {
    if (persona) {
      setFormData({
        ...persona,
        personality: typeof persona.personality === 'object' 
          ? JSON.stringify(persona.personality, null, 2) 
          : persona.personality || '{}',
        meta: typeof persona.meta === 'object' 
          ? persona.meta 
          : (persona.meta ? JSON.parse(persona.meta) : {}),
        referenceOutfits: persona.referenceOutfits || [],
        provider: persona.provider || 'rpm',
        hedraConfig: typeof persona.hedraConfig === 'object'
          ? persona.hedraConfig
          : (persona.hedraConfig ? JSON.parse(persona.hedraConfig) : {})
      });
    } else {
      // Reset to default values for new persona
      setFormData({
        name: '',
        description: '',
        voiceId: 'pNInz6obpgDQGcFmaJgB',
        modelUri: '',
        imageUrl: '',
        xUrl: '',
        pricingPerMin: 30,
        is_published: false,
        category: '',
        preferredGenres: [],
        audioReferences: [],
        vision_enabled: false,
        vision_capture_interval: 5,
        systemPrompt: '',
        personality: '{}',
        meta: {},
        referenceOutfits: [],
        provider: 'rpm',
        hedraConfig: {}
      });
    }
  }, [persona]);

  const handleFileUpload = async (
    file: File,
    type: 'image' | 'model',
    setUploading: (value: boolean) => void,
    inputRef: React.RefObject<HTMLInputElement>
  ) => {
    setUploading(true);
    try {
      // Get file extension
      const fileExtension = file.name.split('.').pop() || (type === 'image' ? 'jpg' : 'glb');
      
      // Get upload URL from backend
      const response = await fetch(`${API_URL}/api/admin/avatar-image-upload-url`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        credentials: 'include',
        body: JSON.stringify({ fileExtension }),
      });

      if (!response.ok) {
        throw new Error('Failed to get upload URL');
      }

      const { uploadUrl, publicUrl } = await response.json();

      let uploadResponse;
      if (!IS_PRODUCTION) {
        // For local development, use FormData
        const formData = new FormData();
        formData.append('image', file);
        
        uploadResponse = await fetch(uploadUrl, {
          method: 'POST',
          body: formData,
          credentials: 'include',
        });
      } else {
        // For production, use S3 pre-signed URL
        uploadResponse = await fetch(uploadUrl, {
          method: 'PUT',
          body: file,
          headers: {
            'Content-Type': type === 'image' ? file.type : 'model/gltf-binary',
          },
        });
      }

      if (!uploadResponse.ok) {
        throw new Error(`Failed to upload ${type}`);
      }

      // Update form with the new URL
      if (type === 'image') {
        setFormData({ ...formData, imageUrl: publicUrl });
      } else {
        setFormData({ ...formData, modelUri: publicUrl });
      }
      toast.success(`${type === 'image' ? 'Image' : '3D model'} uploaded successfully`);
    } catch (error) {
      console.error(`Error uploading ${type}:`, error);
      toast.error(`Failed to upload ${type}`);
    } finally {
      setUploading(false);
      if (inputRef.current) {
        inputRef.current.value = '';
      }
    }
  };

  const handleImageUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    // Validate file type
    if (!file.type.startsWith('image/')) {
      toast.error('Please select an image file');
      return;
    }

    // Validate file size (10MB limit)
    if (file.size > 10 * 1024 * 1024) {
      toast.error('Image size must be less than 10MB');
      return;
    }

    await handleFileUpload(file, 'image', setIsUploadingImage, fileInputRef as React.RefObject<HTMLInputElement>);
  };

  const handleModelUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    // Validate file extension
    const fileExtension = file.name.toLowerCase().split('.').pop();
    if (fileExtension !== 'glb' && fileExtension !== 'gltf') {
      toast.error('Please select a .glb or .gltf file');
      return;
    }

    // Validate file size (50MB limit)
    if (file.size > 50 * 1024 * 1024) {
      toast.error('3D model size must be less than 50MB');
      return;
    }

    await handleFileUpload(
      file,
      'model',
      setIsUploadingModel,
      modelFileInputRef as React.RefObject<HTMLInputElement>
    );
  };

  const handleCreateHedraAvatar = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    if (!persona?.id) {
      toast.error('Please save the persona first before creating a Hedra avatar');
      return;
    }

    // Validate file type
    if (!file.type.startsWith('image/')) {
      toast.error('Please select an image file');
      return;
    }

    // Validate file size (10MB limit)
    if (file.size > 10 * 1024 * 1024) {
      toast.error('Image size must be less than 10MB');
      return;
    }

    setIsCreatingHedraAvatar(true);
    try {
      const formData = new FormData();
      formData.append('image', file);

      const response = await fetch(`${API_URL}/api/admin/personas/${persona.id}/create-hedra-avatar`, {
        method: 'POST',
        body: formData,
        credentials: 'include'
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Failed to create Hedra avatar');
      }

      const result = await response.json();
      toast.success('Hedra avatar created successfully!');
      
      // Update the status
      setHedraAvatarStatus({
        hasAvatar: true,
        avatarId: result.avatarId,
        imageUrl: result.imageUrl
      });

      // Update the form data with the new config
      setFormData(prevData => ({
        ...prevData,
        hedraConfig: result.config
      }));

    } catch (error) {
      console.error('Error creating Hedra avatar:', error);
      toast.error(error instanceof Error ? error.message : 'Failed to create Hedra avatar');
    } finally {
      setIsCreatingHedraAvatar(false);
      if (hedraFileInputRef.current) {
        hedraFileInputRef.current.value = '';
      }
    }
  };

  const handleCreateHedraAvatarFromProfile = async () => {
    if (!persona?.id) {
      toast.error('Please save the persona first before creating a Hedra avatar');
      return;
    }

    if (!formData.imageUrl) {
      toast.error('No profile picture available');
      return;
    }

    setIsCreatingHedraAvatar(true);
    try {
      const response = await fetch(`${API_URL}/api/admin/personas/${persona.id}/create-hedra-avatar`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ useProfilePic: 'true' }),
        credentials: 'include'
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Failed to create Hedra avatar');
      }

      const result = await response.json();
      toast.success('Hedra avatar created from profile picture!');
      
      // Update the status
      setHedraAvatarStatus({
        hasAvatar: true,
        avatarId: result.avatarId,
        imageUrl: result.imageUrl
      });

      // Update the form data with the new config
      setFormData(prevData => ({
        ...prevData,
        hedraConfig: result.config
      }));

    } catch (error) {
      console.error('Error creating Hedra avatar:', error);
      toast.error(error instanceof Error ? error.message : 'Failed to create Hedra avatar');
    } finally {
      setIsCreatingHedraAvatar(false);
    }
  };

  const handleRegenerateHedraAvatar = async () => {
    if (!persona?.id) return;

    setIsCreatingHedraAvatar(true);
    try {
      // First, clear the existing avatar
      const deleteResponse = await fetch(`${API_URL}/api/admin/personas/${persona.id}/hedra-avatar`, {
        method: 'DELETE',
        credentials: 'include'
      });

      if (!deleteResponse.ok) {
        throw new Error('Failed to clear existing avatar');
      }

      // Reset the status
      setHedraAvatarStatus({ hasAvatar: false });
      setFormData({
        ...formData,
        provider: 'rpm', // Switch back to RPM since Hedra avatar is removed
        hedraConfig: {}
      });
      
      toast.success('Hedra avatar cleared. You can now create a new one.');
      setShowReplaceConfirm(false);
    } catch (error) {
      console.error('Error regenerating Hedra avatar:', error);
      toast.error('Failed to clear Hedra avatar');
    } finally {
      setIsCreatingHedraAvatar(false);
    }
  };

  const handleSubmit = async () => {
    setIsSaving(true);
    try {
      await onSave(formData);
      onClose();
    } catch (error) {
      console.error('Error saving persona:', error);
    } finally {
      setIsSaving(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/70" onClick={onClose} />
      
      {/* Modal */}
      <div className="relative z-10 w-full max-w-4xl h-[90vh] bg-gray-900 rounded-lg shadow-xl flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between p-6 border-b border-gray-700 flex-shrink-0">
          <h2 className="text-xl font-semibold text-white">{title}</h2>
          <button
            onClick={onClose}
            className="text-gray-400 hover:text-white transition-colors"
          >
            <X size={24} />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 overflow-y-auto flex-grow">
          <div className="space-y-6">
            {/* Basic Information */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-1">Name *</label>
                <Input
                  value={formData.name}
                  onChange={(e) => setFormData({...formData, name: e.target.value})}
                  placeholder="Enter persona name"
                  className="bg-gray-800 border-gray-600 text-white placeholder-gray-400"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-1">Description</label>
                <Input
                  value={formData.description}
                  onChange={(e) => setFormData({...formData, description: e.target.value})}
                  placeholder="Brief description"
                  className="bg-gray-800 border-gray-600 text-white placeholder-gray-400"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-1">Avatar Provider</label>
                <select
                  value={formData.provider || 'rpm'}
                  onChange={(e) => {
                    const newProvider = e.target.value as 'rpm' | 'hedra';
                    // Only allow switching to Hedra if avatar exists
                    if (newProvider === 'hedra' && !hedraAvatarStatus.hasAvatar) {
                      toast.error('Please create a Hedra avatar first before switching to Hedra provider');
                      return;
                    }
                    setFormData({...formData, provider: newProvider});
                  }}
                  className="w-full bg-gray-800 border border-gray-600 text-white rounded px-3 py-2"
                >
                  <option value="rpm">Ready Player Me (RPM)</option>
                  <option value="hedra" disabled={!hedraAvatarStatus.hasAvatar}>
                    Hedra {!hedraAvatarStatus.hasAvatar && '(Avatar Required)'}
                  </option>
                </select>
                {formData.provider === 'hedra' && hedraAvatarStatus.hasAvatar && (
                  <p className="text-xs text-green-400 mt-1 flex items-center gap-1">
                    <CheckCircle size={12} />
                    Hedra avatar active (ID: {hedraAvatarStatus.avatarId?.slice(0, 8)}...)
                  </p>
                )}
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-1">Voice ID *</label>
                <Input
                  value={formData.voiceId}
                  onChange={(e) => setFormData({...formData, voiceId: e.target.value})}
                  placeholder="ElevenLabs voice ID"
                  className="bg-gray-800 border-gray-600 text-white placeholder-gray-400"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-1">Model URI</label>
                <div className="flex gap-2">
                  <Input
                    value={formData.modelUri}
                    onChange={(e) => setFormData({...formData, modelUri: e.target.value})}
                    placeholder="Enter 3D model URL or upload"
                    className="bg-gray-800 border-gray-600 text-white placeholder-gray-400 flex-1"
                    disabled={isUploadingModel}
                  />
                  <input
                    ref={modelFileInputRef}
                    type="file"
                    accept=".glb,.gltf"
                    onChange={handleModelUpload}
                    className="hidden"
                  />
                  <Button
                    type="button"
                    onClick={() => modelFileInputRef.current?.click()}
                    disabled={isUploadingModel}
                    className="flex items-center gap-2"
                    variant="outline"
                  >
                    <Upload size={16} />
                    {isUploadingModel ? 'Uploading...' : 'Upload'}
                  </Button>
                </div>
              </div>
            </div>

            {/* Image Upload */}
            <div>
              <label className="block text-sm font-medium text-gray-300 mb-1">Avatar Image</label>
              <div className="flex gap-2">
                <Input
                  value={formData.imageUrl || ''}
                  onChange={(e) => setFormData({...formData, imageUrl: e.target.value})}
                  placeholder="Enter image URL or upload"
                  className="bg-gray-800 border-gray-600 text-white placeholder-gray-400 flex-1"
                  disabled={isUploadingImage}
                />
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  onChange={handleImageUpload}
                  className="hidden"
                />
                <Button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isUploadingImage}
                  className="flex items-center gap-2"
                  variant="outline"
                >
                  <Upload size={16} />
                  {isUploadingImage ? 'Uploading...' : 'Upload'}
                </Button>
              </div>
              {formData.imageUrl && (
                <div className="mt-2">
                  <img 
                    src={formData.imageUrl} 
                    alt="Avatar preview" 
                    className="w-20 h-20 object-cover rounded-lg border border-gray-600"
                  />
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-1">X (Twitter) URL</label>
                <Input
                  value={formData.xUrl}
                  onChange={(e) => setFormData({...formData, xUrl: e.target.value})}
                  placeholder="https://x.com/username"
                  className="bg-gray-800 border-gray-600 text-white placeholder-gray-400"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-1">Pricing (Credits per min)</label>
                <Input
                  type="number"
                  value={formData.pricingPerMin}
                  onChange={(e) => setFormData({...formData, pricingPerMin: parseInt(e.target.value)})}
                  min="1"
                  className="bg-gray-800 border-gray-600 text-white placeholder-gray-400"
                />
              </div>
            </div>

            {/* Category and Publishing */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-1">Category</label>
                <select
                  value={formData.category || ''}
                  onChange={(e) => setFormData({...formData, category: e.target.value})}
                  className="w-full p-2 border border-gray-600 rounded-md bg-gray-800 text-white"
                >
                  <option value="">Select Category</option>
                  <option value="vc">Venture Capital</option>
                  <option value="producer">Music Producer</option>
                  <option value="creator">Creator</option>
                  <option value="stylist">AI Stylist</option>
                  <option value="fitness">Fitness Coach</option>
                </select>
              </div>
              <div className="flex items-center space-x-2 mt-6">
                <input
                  type="checkbox"
                  id="published"
                  checked={formData.is_published}
                  onChange={(e) => setFormData({...formData, is_published: e.target.checked})}
                  className="rounded border-gray-600 bg-gray-800 text-blue-600"
                />
                <label htmlFor="published" className="text-sm font-medium text-gray-300 cursor-pointer">
                  Published (visible on homepage)
                </label>
              </div>
            </div>

            {/* Reference Outfits - Only for Stylists */}
            {formData.category === 'stylist' && (
              <div>
                <ReferenceOutfitsManager
                  value={formData.referenceOutfits || []}
                  onChange={(outfits) => setFormData({...formData, referenceOutfits: outfits})}
                  personaId={formData.id || 'new-persona'}
                />
              </div>
            )}

            {/* Music Production Fields - Only for Producers */}
            {formData.category === 'producer' && (
              <div className="space-y-4">
                <h3 className="text-lg font-medium text-gray-200">Music Production Settings</h3>
                <div>
                  <label className="block text-sm font-medium text-gray-300 mb-1">Preferred Genres</label>
                  <TagInput
                    value={formData.preferredGenres || []}
                    onChange={(tags) => setFormData({...formData, preferredGenres: tags})}
                    placeholder="Add genres (e.g., hip-hop, electronic)"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-300 mb-1">Audio References</label>
                  <TagInput
                    value={formData.audioReferences || []}
                    onChange={(urls) => setFormData({...formData, audioReferences: urls})}
                    placeholder="Add audio reference URLs"
                  />
                </div>
              </div>
            )}

            {/* Exercise Configuration - Only for Fitness/Coach */}
            {formData.category === 'fitness' && (
              <div className="space-y-4">
                <h3 className="text-lg font-medium text-gray-200">Available Exercises</h3>
                <div className="grid grid-cols-2 gap-3">
                  {[
                    { name: EXERCISE.SQUATS, defaultSets: 3, defaultReps: 10 },
                    { name: EXERCISE.PUSH_UPS, defaultSets: 3, defaultReps: 8 },
                    { name: EXERCISE.LUNGES, defaultSets: 3, defaultReps: 10 },
                    { name: EXERCISE.JUMPING_JACKS, defaultSets: 3, defaultReps: 15 },
                    { name: EXERCISE.PLANKS, defaultSets: 3, defaultReps: 30 },
                    { name: EXERCISE.CHIN_UPS, defaultSets: 3, defaultReps: 5 }
                  ].map((exercise) => {
                    const exercises = formData.meta?.exercises || [];
                    const isEnabled = exercises.some((e: any) => e.name === exercise.name && e.enabled);
                    
                    return (
                      <div key={exercise.name} className="flex items-center space-x-2 p-3 bg-gray-800 rounded-lg">
                        <input
                          type="checkbox"
                          id={`exercise-${exercise.name}`}
                          checked={isEnabled}
                          onChange={(e) => {
                            const newExercises = [...exercises];
                            const existingIndex = newExercises.findIndex((ex: any) => ex.name === exercise.name);
                            
                            if (e.target.checked) {
                              if (existingIndex >= 0) {
                                newExercises[existingIndex] = { ...newExercises[existingIndex], enabled: true };
                              } else {
                                newExercises.push({
                                  name: exercise.name,
                                  enabled: true,
                                  sets: exercise.defaultSets,
                                  reps: exercise.defaultReps,
                                  rest: 60
                                });
                              }
                            } else {
                              if (existingIndex >= 0) {
                                newExercises[existingIndex] = { ...newExercises[existingIndex], enabled: false };
                              }
                            }
                            
                            setFormData({
                              ...formData,
                              meta: {
                                ...formData.meta,
                                exercises: newExercises
                              }
                            });
                          }}
                          className="rounded border-gray-600 bg-gray-700 text-blue-600"
                        />
                        <label htmlFor={`exercise-${exercise.name}`} className="text-sm font-medium text-gray-300 cursor-pointer">
                          {exercise.name}
                        </label>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Vision Settings */}
            <div className="space-y-4">
              <h3 className="text-lg font-medium text-gray-200">Vision Settings</h3>
              <div className="flex items-center space-x-2">
                <input
                  type="checkbox"
                  id="vision-enabled"
                  checked={formData.vision_enabled || false}
                  onChange={(e) => setFormData({...formData, vision_enabled: e.target.checked})}
                  className="rounded border-gray-600 bg-gray-800 text-blue-600"
                />
                <label htmlFor="vision-enabled" className="text-sm font-medium text-gray-300 cursor-pointer">
                  Enable Vision Capabilities
                </label>
              </div>
              {formData.vision_enabled && (
                <div>
                  <label className="block text-sm font-medium text-gray-300 mb-1">
                    Vision Capture Interval (seconds)
                  </label>
                  <Input
                    type="number"
                    value={formData.vision_capture_interval || 5}
                    onChange={(e) => setFormData({...formData, vision_capture_interval: parseInt(e.target.value) || 5})}
                    min="1"
                    max="60"
                    className="bg-gray-800 border-gray-600 text-white placeholder-gray-400"
                  />
                </div>
              )}
            </div>

            {/* Advanced Settings */}
            <div className="space-y-4">
              <h3 className="text-lg font-medium text-gray-200">Advanced Settings</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-300 mb-1">Personality JSON</label>
                  <textarea
                    className="w-full p-3 border border-gray-600 rounded-md h-24 bg-gray-800 text-white placeholder-gray-400"
                    value={formData.personality || ''}
                    onChange={(e) => setFormData({...formData, personality: e.target.value})}
                    placeholder='{"tone": "friendly", "style": "casual"}'
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-300 mb-1">Meta JSON</label>
                  <textarea
                    className="w-full p-3 border border-gray-600 rounded-md h-24 bg-gray-800 text-white placeholder-gray-400"
                    value={typeof formData.meta === 'object' ? JSON.stringify(formData.meta, null, 2) : formData.meta}
                    onChange={(e) => setFormData({...formData, meta: e.target.value})}
                    placeholder='{"additionalInfo": "custom metadata"}'
                  />
                </div>
              </div>
            </div>

            {/* Hedra Avatar Creation Section */}
            <div className="space-y-4">
              <h3 className="text-lg font-medium text-gray-200">Hedra Avatar Configuration</h3>
              
              {!hedraAvatarStatus.hasAvatar ? (
                <div className="p-4 bg-yellow-900/20 border border-yellow-700 rounded-lg">
                  <div className="flex items-start gap-3">
                    <AlertCircle className="text-yellow-500 mt-1" size={20} />
                    <div className="flex-1">
                      <p className="text-sm text-yellow-200 font-medium">No Hedra Avatar Created</p>
                      <p className="text-xs text-gray-400 mt-1">
                        Create a Hedra avatar to enable the Hedra provider option. You can either upload a new image or use the existing profile picture.
                      </p>
                      
                      {persona?.id && (
                        <div className="mt-4 space-y-3">
                          <div className="flex items-center gap-4">
                            <label className="flex items-center gap-2 cursor-pointer">
                              <input
                                type="radio"
                                name="hedraOption"
                                value="upload"
                                checked={hedraCreationOption === 'upload'}
                                onChange={() => setHedraCreationOption('upload')}
                                className="text-blue-600"
                              />
                              <span className="text-sm text-gray-300">Upload new image</span>
                            </label>
                            
                            {formData.imageUrl && (
                              <label className="flex items-center gap-2 cursor-pointer">
                                <input
                                  type="radio"
                                  name="hedraOption"
                                  value="profile"
                                  checked={hedraCreationOption === 'profile'}
                                  onChange={() => setHedraCreationOption('profile')}
                                  className="text-blue-600"
                                />
                                <span className="text-sm text-gray-300">Use profile picture</span>
                              </label>
                            )}
                          </div>
                          
                          <div className="flex items-center gap-3">
                            {hedraCreationOption === 'upload' && (
                              <>
                                <input
                                  ref={hedraFileInputRef}
                                  type="file"
                                  accept="image/*"
                                  onChange={handleCreateHedraAvatar}
                                  className="hidden"
                                />
                                <Button
                                  type="button"
                                  onClick={() => hedraFileInputRef.current?.click()}
                                  disabled={isCreatingHedraAvatar}
                                  className="flex items-center gap-2"
                                  variant="outline"
                                >
                                  {isCreatingHedraAvatar ? (
                                    <><Loader2 size={16} className="animate-spin" /> Creating...</>
                                  ) : (
                                    <><Upload size={16} /> Upload & Create Avatar</>
                                  )}
                                </Button>
                              </>
                            )}
                            
                            {hedraCreationOption === 'profile' && (
                              <Button
                                type="button"
                                onClick={() => handleCreateHedraAvatarFromProfile()}
                                disabled={isCreatingHedraAvatar || !formData.imageUrl}
                                className="flex items-center gap-2"
                                variant="outline"
                              >
                                {isCreatingHedraAvatar ? (
                                  <><Loader2 size={16} className="animate-spin" /> Creating...</>
                                ) : (
                                  <>Create from Profile Picture</>
                                )}
                              </Button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="p-4 bg-green-900/20 border border-green-700 rounded-lg">
                  <div className="flex items-start gap-3">
                    <CheckCircle className="text-green-500 mt-1" size={20} />
                    <div className="flex-1">
                      <p className="text-sm text-green-200 font-medium">Hedra Avatar Active</p>
                      <p className="text-xs text-gray-400 mt-1">
                        Avatar ID: {hedraAvatarStatus.avatarId}
                      </p>
                      {hedraAvatarStatus.imageUrl && (
                        <div className="mt-3">
                          <img 
                            src={hedraAvatarStatus.imageUrl} 
                            alt="Hedra avatar" 
                            className="w-16 h-16 object-cover rounded-lg border border-green-700"
                          />
                        </div>
                      )}
                      
                      <Button
                        type="button"
                        onClick={() => setShowReplaceConfirm(true)}
                        disabled={isCreatingHedraAvatar}
                        className="mt-3 flex items-center gap-2"
                        variant="outline"
                        size="sm"
                      >
                        <RefreshCw size={14} />
                        Replace Avatar
                      </Button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* System Prompt */}
            <div>
              <label className="block text-sm font-medium text-gray-300 mb-1">System Prompt *</label>
              <textarea
                className="w-full p-3 border border-gray-600 rounded-md h-48 bg-gray-800 text-white placeholder-gray-400"
                value={formData.systemPrompt}
                onChange={(e) => setFormData({...formData, systemPrompt: e.target.value})}
                placeholder="Enter the system prompt for this persona..."
              />
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-3 p-6 border-t border-gray-700 flex-shrink-0 bg-gray-900">
          <Button
            variant="outline"
            onClick={onClose}
            disabled={isSaving}
          >
            Cancel
          </Button>
          <Button
            onClick={handleSubmit}
            disabled={isSaving || !formData.name || !formData.voiceId || !formData.systemPrompt}
          >
            {isSaving ? 'Saving...' : (persona ? 'Update Persona' : 'Create Persona')}
          </Button>
        </div>
      </div>
      
      {/* Replace Avatar Confirmation Modal */}
      {showReplaceConfirm && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/50" onClick={() => setShowReplaceConfirm(false)} />
          <div className="relative z-10 max-w-md w-full bg-gray-800 rounded-lg p-6 shadow-xl">
            <div className="flex items-start gap-4">
              <div className="flex-shrink-0">
                <AlertCircle className="text-yellow-500" size={24} />
              </div>
              <div className="flex-1">
                <h3 className="text-lg font-semibold text-white mb-2">Replace Hedra Avatar?</h3>
                <p className="text-sm text-gray-300 mb-4">
                  This will delete the existing avatar. You'll need to upload a new image to create a replacement avatar.
                </p>
                <div className="flex gap-3 justify-end">
                  <Button
                    variant="outline"
                    onClick={() => setShowReplaceConfirm(false)}
                    className="text-gray-300"
                  >
                    Cancel
                  </Button>
                  <Button
                    onClick={() => {
                      setShowReplaceConfirm(false);
                      handleRegenerateHedraAvatar();
                    }}
                    className="bg-red-600 hover:bg-red-700 text-white"
                  >
                    Replace Avatar
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};