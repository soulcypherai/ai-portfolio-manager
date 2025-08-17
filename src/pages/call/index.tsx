import { useParams } from "react-router-dom";
import { useSelector } from "@/store";
import HedraCallPage from "./hedra";
import RPMCallPage from "./rpm";

/**
 * Call Page Router
 * Determines whether to use Hedra or RPM call page based on avatar provider
 */
const CallPage = () => {
  const { slug } = useParams();
  const personas = useSelector((state) => state.app.personas);
  
  // Find the current persona by slug
  const currentPersona = personas.find((p) => p.slug === slug);
  
  // Check if it's a Hedra avatar
  const isHedra = currentPersona?.provider === 'hedra';
  
  console.log('[CallPage Router] Routing decision:', {
    slug,
    provider: currentPersona?.provider,
    isHedra,
    personaName: currentPersona?.name
  });
  
  // Route to appropriate implementation
  return isHedra ? <HedraCallPage /> : <RPMCallPage />;
};

export default CallPage;